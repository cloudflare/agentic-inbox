import assert from "node:assert/strict";
import test from "node:test";
import type { Env } from "../workers/types";
import { app, receiveEmail } from "../workers/index";
import { isPromptInjection } from "../workers/lib/ai";
import { Folders } from "../shared/folders";

const address = "owner@example.com";
const original = {
	id: "original", message_id: "original@example.org", thread_id: "thread",
	sender: "friend@example.org", recipient: address, subject: "Hello", body: "Hello!",
	folder_id: Folders.INBOX,
};

function fixture() {
	const saved: { folder: string; message: typeof original }[] = [];
	const sent: EmailMessageBuilder[] = [];
	const removed: string[] = [];
	const mailbox = {
		async checkSendRateLimit() { return null; },
		async getEmail() { return original; },
		async findThreadBySubject() { return null; },
		async markThreadRead() {},
		async createEmail(folder: string, message: typeof original) { saved.push({ folder, message }); },
	};
	const env = {
		BUCKET: {
			head: async (key: string) => key === `mailboxes/${address}.json` ? {} : null,
			get: async () => ({ json: async () => ({}) }),
			put: async () => {},
			delete: async (keys: string[]) => { removed.push(...keys); },
		},
		MAILBOX: { get: () => mailbox, idFromName: (id: string) => id, getByName: () => mailbox },
		DOMAINS: "example.com",
		EMAIL_ADDRESSES: [address],
		EMAIL: { async send(message: EmailMessageBuilder) {
			sent.push(message);
			return { messageId: "provider-id@example.com" };
		} },
	};
	function post(path: string, data: Record<string, unknown> = {}) {
		return app.request(`/api/v1/mailboxes/${address}/${path}`, {
			method: "POST", headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ from: address, to: original.sender, subject: "Reply", text: "Hi", ...data }),
		}, env);
	}
	return { env, saved, sent, post, removed, mailbox };
}

for (const path of ["emails", "emails/original/reply", "emails/original/forward"]) {
	test(`${path} never reports a rejected delivery as sent`, async () => {
		const { env, saved, post, removed } = fixture();
		env.EMAIL.send = async () => { throw Object.assign(new Error("Private detail"), { code: "E_DAILY_LIMIT_EXCEEDED" }); };
		const response = await post(path, { attachments: [{ content: "SGk=", filename: "t.txt", type: "text/plain", disposition: "attachment" }] });
		assert.equal(response.status, 429);
		assert.doesNotMatch(await response.text(), /Private detail/);
		assert.equal(saved.length, 0);
		assert.equal(removed.length, 1);
	});
	test(`${path} stores one sent copy after acceptance`, async () => {
		const { saved, sent, post } = fixture();
		const response = await post(path);
		assert.equal(response.ok, true);
		assert.equal(saved.length, 1);
		assert.equal(saved[0].folder, Folders.SENT);
		assert.equal(sent.length, 1);
		assert.equal(sent[0].headers?.["In-Reply-To"], path.endsWith("reply") ? "<original@example.org>" : undefined);
		assert.equal(saved[0].message.message_id, "provider-id@example.com");
	});
}

test("envelope routing stores Bcc without requiring a visible To header", async () => {
	const { env, saved } = fixture();
	const raw = new TextEncoder().encode("From: friend@example.org\r\nSubject: A note\r\n\r\nHi there.");
	const result = await receiveEmail({
		to: address.toUpperCase(), from: "friend@example.org", rawSize: raw.length,
		raw: new Response(raw).body!, setReject() { assert.fail("unexpected rejection"); },
	}, env as unknown as Env);
	assert.equal(saved[0]?.folder, Folders.INBOX);
	assert.equal(result?.mailboxId, address);
	assert.equal(result?.emailId, saved[0].message.id);
});

test("a To header cannot override the envelope recipient", async () => {
	const { env, saved } = fixture();
	const raw = new TextEncoder().encode(`To: ${address}\r\nFrom: test@example.org\r\n\r\nMessage`);
	let rejected = false;
	await receiveEmail({
		to: "other@example.com", from: "test@example.org", rawSize: raw.length,
		raw: new Response(raw).body!, setReject() { rejected = true; },
	}, env as unknown as Env);
	assert.equal(rejected, true);
	assert.equal(saved.length, 0);
});

test("scanner accepts only an explicit negative verdict", async () => {
	for (const [response, block] of [["NO", false], [" YES ", true], ["", true], ["unsure", true]] as const) {
		const ai = { run: async () => ({ response }) } as unknown as Ai;
		assert.equal(await isPromptInjection(ai, "Would next Thursday work?"), block);
	}
});

test("web attachments arrive at the email binding as the exact file bytes", async () => {
	const { post, sent } = fixture();
	const file = Uint8Array.from([0, 1, 127, 128, 255, 10, 13]);
	const response = await post("emails", {
		attachments: ["attachment", "inline"].map(disposition => ({
			content: Buffer.from(file).toString("base64"), type: "image/png",
			filename: "image.png", disposition, contentId: "logo",
		})),
	});
	assert.equal(response.status, 202);
	assert.equal(sent.length, 1);
	for (const attachment of sent[0].attachments!) assert.deepEqual(attachment.content, file);
	assert.equal(sent[0].attachments![1].contentId, "logo");
});

test("invalid attachment data never reaches the provider", async () => {
	const { post, sent, saved } = fixture();
	const response = await post("emails", {
		attachments: [{ content: "**broken", type: "text/plain", filename: "file.txt", disposition: "attachment" }],
	});
	assert.equal(response.status, 400);
	assert.equal(sent.length, 0);
	assert.equal(saved.length, 0);
});

test("draft updates replace attachment references only after a successful save", async () => {
	const { post, saved, mailbox, removed, sent } = fixture();
	const draftId = crypto.randomUUID();
	const file = { filename: "复核.json", type: "application/json", disposition: "attachment", content: "e30=" };
	let files: { filename: string; size: number }[] = [];
	Object.assign(mailbox, {
		updateDraft: async (id: string, _fields: object, replacements: typeof files) => {
			assert.equal(id, draftId);
			files = replacements;
			return [{ id: "old", filename: "old.txt" }];
		},
	});
	const res = await post("drafts", { draft_id: draftId, body: "hello", attachments: [file] });
	assert.equal(res.status, 200);
	const data = await res.json();
	assert.ok(data && typeof data === "object" && "id" in data);
	assert.equal(data.id, draftId);
	assert.equal(saved.length, 0);
	assert.equal(sent.length, 0);
	assert.equal(files[0].size, 2);
	assert.deepEqual(removed, [`attachments/${draftId}/old/old.txt`]);
	Object.assign(mailbox, { updateDraft: async () => null });
	const missing = await post("drafts", { draft_id: draftId, body: "hello", attachments: [file] });
	assert.equal(missing.status, 404);
	assert.equal(removed.length, 2);
	assert.ok(removed[1].endsWith("/复核.json"));
});

test("the app rejects a mismatched sender before accepting mail", async () => {
	const { post, sent, saved } = fixture();
	const res = await post("emails", { from: "different@example.com" });
	assert.equal(res.status, 400);
	assert.equal(sent.length + saved.length, 0);
});

test("an automated incoming message is delivered without triggering AI", async () => {
	const { env, saved } = fixture();
	const raw = new TextEncoder().encode("From: friend@example.org\r\nAuto-Submitted: auto-replied\r\n\r\nAutomatic reply");
	const result = await receiveEmail({
		to: address, from: "friend@example.org", rawSize: raw.length,
		raw: new Response(raw).body!, setReject() { assert.fail("unexpected rejection"); },
	}, env as unknown as Env);
	assert.equal(result, undefined);
	assert.equal(saved.length, 1);
	assert.equal(saved[0]?.folder, Folders.INBOX);
});
