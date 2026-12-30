import assert from "node:assert/strict";
import test from "node:test";
import type { Env } from "../workers/types";
import { createAutomaticDraft, getPreferences, messageForAI } from "../workers/agent/assistant";
import { toolState } from "../app/lib/agent-tools";
import { Folders } from "../shared/folders";

const owner = "owner@example.com";
const incoming = {
	id: "incoming", sender: "sender@example.org", recipient: owner, thread_id: "thread",
	folder_id: Folders.INBOX, subject: "Dinner?", body: "<p>How about Friday?</p>",
	date: "2026-12-29T00:00:00.000Z", read: false, starred: false,
};
const reply = "Thank you! What time works for you on Friday?";

function fixture(options: { scan?: string; autoDraft?: boolean; fallback?: boolean; body?: string; response?: string } = {}) {
	const calls: { model: string; input: any; options: any }[] = [];
	const saved: { folder: string; email: any }[] = [];
	const mailbox = {
		getEmail: async () => ({ ...incoming, body: options.body ?? incoming.body }),
		createEmail: async (folder: string, email: unknown) => { saved.push({ folder, email }); },
	};
	const env = {
		AI_GATEWAY: "inbox-test", AI_MODEL: "@cf/zai-org/glm-4.7-flash",
		MAILBOX: { get: () => mailbox, idFromName: (name: string) => name },
		BUCKET: { get: async () => ({ json: async () => ({ agentAutoDraft: options.autoDraft, agentSystemPrompt: "  Be brief.  " }) }) },
		AI: { run: async (model: string, input: any, opts: any) => {
			calls.push({ model, input, options: opts });
			if (!opts?.returnRawResponse) {
				return { response: input.max_tokens === 10 ? options.scan ?? "NO" : input.messages[1].content };
			}
			if (options.fallback && model.includes("glm-")) {
				return Response.json({ error: { message: "Model unavailable" } }, { status: 503 });
			}
			return Response.json({
				choices: [{ index: 0, message: { role: "assistant", content: options.response ?? reply }, finish_reason: "stop" }],
				usage: { prompt_tokens: 12, completion_tokens: 10, total_tokens: 22 },
			});
		} },
	} as unknown as Env;
	return { env, calls, saved };
}

for (const fallback of [false, true]) {
	test("automatic draft uses the private gateway without tools" + (fallback ? " after model failure" : ""), async () => {
		const { env, calls, saved } = fixture({ fallback });
		const id = await createAutomaticDraft(env, owner, incoming.id, "Be brief.");
		const generations = calls.filter(c => c.options?.returnRawResponse);
		assert.deepEqual(generations.map(c => c.model), [env.AI_MODEL, ...(fallback ? ["@cf/meta/llama-4-scout-17b-16e-instruct"] : [])]);
		for (const c of generations) {
			assert.equal(c.options.gateway.id, "inbox-test");
			assert.equal(c.options.gateway.collectLog, false);
			assert.equal(c.options.gateway.skipCache, true);
			assert.equal(c.input.tools, undefined);
		}
		assert.equal(saved.length, 1);
		const { email, folder } = saved[0];
		assert.equal(folder, Folders.DRAFT);
		assert.equal(email.id, id);
		assert.equal(email.recipient, incoming.sender);
		assert.equal(email.in_reply_to, incoming.id);
		assert.equal(email.thread_id, incoming.thread_id);
		assert.equal(email.subject, "Re: Dinner?");
		assert.ok(email.body.includes(reply));
		assert.ok(email.body.includes("<blockquote"));
	});
}

test("automatic drafting stops on suspicious, ambiguous, empty or oversized input", async () => {
	for (const options of [{ scan: "YES" }, { scan: "" }, { body: "" }, { body: "x".repeat(10001) }]) {
		const { env, calls, saved } = fixture(options);
		assert.equal(await createAutomaticDraft(env, owner, incoming.id, ""), undefined);
		assert.equal(saved.length, 0);
		assert.equal(calls.filter(c => c.options?.returnRawResponse).length, 0);
	}
});

test("mailbox preferences and bounded email context are respected", async () => {
	for (const autoDraft of [undefined, false, true]) {
		const { env } = fixture({ autoDraft });
		assert.deepEqual(await getPreferences(env, owner), { autoDraft: autoDraft !== false, instructions: "Be brief." });
	}
	const summary = messageForAI({ ...incoming, raw_headers: "private" }, 3);
	assert.equal(summary.text, "How");
	assert.ok(!("raw_headers" in summary));
});

test("only saved drafts can be opened from static or dynamic AI tool results", () => {
	const result = { state: "output-available", input: {}, toolCallId: "tool", output: { status: "draft_saved", draftId: "id" } } as const;
	assert.equal(toolState({ ...result, type: "tool-draft_reply" })?.draftId, "id");
	assert.equal(toolState({ ...result, type: "dynamic-tool", toolName: "draft_email" })?.draftId, "id");
	const failed = toolState({ ...result, type: "tool-draft_email", output: { error: "Cannot save" } });
	assert.equal(failed?.failed, true);
	assert.equal(failed?.draftId, undefined);
	assert.equal(toolState({ ...result, type: "tool-list_emails" })?.draftId, undefined);
});
