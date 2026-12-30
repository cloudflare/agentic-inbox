// Copyright (c) 2026 Cloudflare, Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0
// Modified by the satoru-labs/agentic-inbox contributors.

import type { Context } from "hono";
import { Folders } from "../../shared/folders";
import { sendEmail } from "../email-sender";
import { removeAttachments, storeAttachments } from "../lib/attachments";
import {
	buildReferencesChain, buildThreadingHeaders, resolveOriginalEmail,
	SenderValidationError, validateSender,
} from "../lib/email-helpers";
import type { MailboxContext } from "../lib/mailbox";
import { SendEmailRequestSchema, type EmailFull } from "../lib/schemas";

function addressList(value?: string | string[]) {
	return (Array.isArray(value) ? value.join(", ") : value)?.toLowerCase() || null;
}

export async function handleSend(c: Context<MailboxContext>, kind: "new" | "reply" | "forward") {
	const mailboxId = c.req.param("mailboxId")!;
	const body = SendEmailRequestSchema.parse(await c.req.json());
	const { to, cc, bcc, from, subject, html, text, attachments } = body;
	const stub = c.var.mailboxStub;

	let sender;
	try {
		sender = validateSender(to, from, mailboxId);
	} catch (e) {
		if (e instanceof SenderValidationError) return c.json({ error: e.message }, 400);
		throw e;
	}

	const id = crypto.randomUUID();
	let inReplyTo = body.in_reply_to;
	let references = body.references ?? [];
	let threadId = body.thread_id || inReplyTo || id;
	if (kind !== "new") {
		const source = await stub.getEmail(c.req.param("id")!);
		if (!source) return c.json({ error: "Original email not found" }, 404);
		if (kind === "reply") {
			const original = await resolveOriginalEmail(stub, source as EmailFull);
			({ originalMsgId: inReplyTo, references, threadId } = buildReferencesChain(original));
		} else {
			inReplyTo = undefined;
			references = [];
			threadId = id;
		}
	}

	const rateLimitError = await stub.checkSendRateLimit();
	if (rateLimitError) return c.json({ error: rateLimitError }, 429);
	const stored = await storeAttachments(c.env.BUCKET, id, attachments);
	const headers = inReplyTo ? buildThreadingHeaders(inReplyTo, references) : undefined;
	let providerId: string;
	try {
		// Only acknowledge a submission once the binding has accepted it.
		const accepted = await sendEmail(c.env.EMAIL, { to, cc, bcc, from, subject, html, text, attachments, headers });
		providerId = accepted.messageId.replace(/^<|>$/g, "");
	} catch (err) {
		await removeAttachments(c.env.BUCKET, id, stored)
			.catch(() => console.error("Could not clean up the unsent attachments"));
		const code = (err as { code?: string })?.code;
		if (code === "E_DAILY_LIMIT_EXCEEDED" || code === "E_RATE_LIMIT_EXCEEDED") {
			return c.json({ error: "Cloudflare sending limit reached. Try again later." }, 429);
		}
		const reason = code && /^E_[A-Z0-9_]+$/.test(code) ? ` (${code})` : "";
		return c.json({ error: `Cloudflare did not confirm submission${reason}. Check the address and sending status.` }, 502);
	}

	const date = new Date().toISOString();
	try {
		await stub.createEmail(Folders.SENT, {
			id, subject, sender: sender.fromEmail, recipient: sender.toStr, date,
			cc: addressList(cc), bcc: addressList(bcc), body: html || text || "",
			in_reply_to: inReplyTo || null, email_references: references.length ? JSON.stringify(references) : null,
			thread_id: threadId, message_id: providerId,
			raw_headers: JSON.stringify([
				{ key: "from", value: typeof from === "string" ? from : `${from.name} <${from.email}>` },
				{ key: "to", value: sender.toStr },
				...(cc ? [{ key: "cc", value: addressList(cc) }] : []),
				...(bcc ? [{ key: "bcc", value: addressList(bcc) }] : []),
				{ key: "subject", value: subject }, { key: "date", value: date },
				{ key: "message-id", value: `<${providerId}>` },
				...Object.entries(headers ?? {}).map(([key, value]) => ({ key: key.toLowerCase(), value })),
			]),
		}, stored);
	} catch {
		// A retry here would send the same email again.
		console.error("Cloudflare accepted the email but saving the sent copy failed");
		return c.json({ id, providerId, status: "sent", warning: "Submitted, but the Sent copy could not be saved. Do not resend." }, 202);
	}
	if (kind === "reply") {
		await stub.markThreadRead(threadId).catch(() => console.warn("Unable to mark thread read"));
	}
	return c.json({ id, providerId, status: "sent" }, 202);
}
