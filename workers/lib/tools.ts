// Copyright (c) 2026 Cloudflare, Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

/**
 * Shared tool business logic for the Agent and MCP server.
 *
 * Each function takes an `env: Env` (or a DO stub) and tool-specific params,
 * performs the business logic (DO calls, data fetching, formatting), and
 * returns a plain object. The Agent and MCP server wrap these results in
 * their own response formats.
 *
 * Functions that already exist in email-helpers.ts (getFullEmail, getFullThread)
 * are reused directly — this module covers the remaining shared operations.
 */

import type { EmailFull } from "./schemas";
import {
	getMailboxStub,
	getFullEmail,
	getFullThread,
	buildQuotedReplyBlock,
	textToHtml,
	listMailboxes,
	generateMessageId,
	buildReferencesChain,
	buildThreadingHeaders,
} from "./email-helpers";
import { verifyDraft, verifyDraftDetailed } from "./ai";
import { sendEmail, SmtpDeliveryError } from "../email-sender";
import { Folders } from "../../shared/folders";
import type { Env } from "../types";

// ── Type casts for DO methods not on the base stub type ────────────
type MailboxSearchStub = {
	searchEmails: (options: {
		query: string;
		folder?: string;
		page?: number;
		limit?: number;
	}) => Promise<unknown>;
};

type RateLimitStub = {
	checkSendRateLimit: () => Promise<string | null>;
};

// ── list_mailboxes ─────────────────────────────────────────────────

export async function toolListMailboxes(env: Env) {
	return listMailboxes(env);
}

// ── list_emails ────────────────────────────────────────────────────

/**
 * Remove raw_headers from list/search results. Full header blocks (ARC/DKIM
 * chains) are several KB per email and are never needed for listing —
 * callers that need them use get_email.
 */
function omitRawHeaders<T extends { raw_headers?: unknown }>(emails: T[]): Omit<T, "raw_headers">[] {
	return emails.map((email) => {
		const { raw_headers: _rawHeaders, ...rest } = email;
		return rest;
	});
}

export async function toolListEmails(
	env: Env,
	mailboxId: string,
	params: { folder: string; limit: number; page: number },
) {
	const stub = getMailboxStub(env, mailboxId);
	const result = await stub.getEmails({
		folder: params.folder,
		limit: params.limit,
		page: params.page,
		sortColumn: "date",
		sortDirection: "DESC",
	});
	return omitRawHeaders(result);
}

// ── get_email ──────────────────────────────────────────────────────

export async function toolGetEmail(
	env: Env,
	mailboxId: string,
	emailId: string,
) {
	const stub = getMailboxStub(env, mailboxId);
	const email = await getFullEmail(stub, emailId);
	if (!email) return { error: "Email not found" };
	return email;
}

// ── get_thread ─────────────────────────────────────────────────────

export async function toolGetThread(
	env: Env,
	mailboxId: string,
	threadId: string,
) {
	const stub = getMailboxStub(env, mailboxId);
	return getFullThread(stub, threadId);
}

// ── search_emails ──────────────────────────────────────────────────

export async function toolSearchEmails(
	env: Env,
	mailboxId: string,
	params: { query: string; folder?: string; page?: number; limit?: number },
) {
	const stub = getMailboxStub(env, mailboxId);
	const result = (await (stub as unknown as MailboxSearchStub).searchEmails({
		query: params.query,
		folder: params.folder,
		page: params.page,
		limit: params.limit,
	})) as Array<{ raw_headers?: unknown }>;
	return omitRawHeaders(result);
}

// ── count_emails ───────────────────────────────────────────────────

/**
 * Count emails in a folder, or matching a search query when one is given.
 * Lets MCP callers plan pagination for list_emails/search_emails without
 * fetching rows.
 */
export async function toolCountEmails(
	env: Env,
	mailboxId: string,
	params: { folder?: string; query?: string },
) {
	const stub = getMailboxStub(env, mailboxId);
	const total = params.query
		? await (stub as unknown as { countSearchResults: (options: { query: string; folder?: string }) => Promise<number> })
			.countSearchResults({ query: params.query, folder: params.folder })
		: await stub.countEmails({ folder: params.folder });
	return { total };
}

// ── draft_reply ────────────────────────────────────────────────────

/**
 * Shared draft-reply logic.
 *
 * @param bodyInput - The reply body text. Can be plain text or HTML.
 * @param options.isPlainText - If true, body is treated as plain text and
 *   converted to HTML. If false, body is treated as HTML.
 * @param options.runVerifyDraft - If true, runs AI verifyDraft on the body.
 *   The agent and MCP both do this, but the agent does it on plain text
 *   while MCP does it on HTML.
 */
export async function toolDraftReply(
	env: Env,
	mailboxId: string,
	params: {
		originalEmailId: string;
		to: string;
		subject: string;
		body: string;
		isPlainText?: boolean;
		runVerifyDraft?: boolean;
	},
): Promise<
	| { status: "draft_saved"; draftId: string; message: string; warning?: string; draft: Record<string, string> }
	| { error: string }
> {
	const stub = getMailboxStub(env, mailboxId);

	// Verify/sanitize if requested. Drafts are human-reviewed before sending
	// and send_* re-verifies, so a verifier outage must not block saving.
	let processedBody = params.body.trim();
	let verifierWarning: string | undefined;
	if (params.runVerifyDraft) {
		const verification = await verifyDraftDetailed(env, processedBody, { fallbackToOriginalOnFailure: true });
		processedBody = verification.body;
		if (!verification.verified) {
			verifierWarning = "Draft body could not be AI-verified and was saved unverified. It will be verified again if sent.";
		}
	}

	// Convert plain text to HTML if needed
	if (params.isPlainText) {
		processedBody = textToHtml(processedBody);
	}

	const draftId = crypto.randomUUID();

	// Get the original email for thread_id and quoted text
	const original = (await stub.getEmail(params.originalEmailId)) as EmailFull | null;
	const threadId = original?.thread_id || params.originalEmailId;

	// Append quoted original message
	const quotedBlock = original
		? buildQuotedReplyBlock({
				date: original.date,
				sender: original.sender || params.to,
				body: original.body ?? undefined,
			})
		: "";
	const bodyHtml = processedBody + quotedBlock;

	await stub.createEmail(
		Folders.DRAFT,
		{
			id: draftId,
			subject: params.subject,
			sender: mailboxId.toLowerCase(),
			recipient: params.to.toLowerCase(),
			date: new Date().toISOString(),
			body: bodyHtml,
			in_reply_to: params.originalEmailId,
			email_references: null,
			thread_id: threadId,
		},
		[],
	);

	return {
		status: "draft_saved",
		draftId,
		message: "Draft saved to Drafts folder. Review it and confirm to send.",
		...(verifierWarning ? { warning: verifierWarning } : {}),
		draft: {
			originalEmailId: params.originalEmailId,
			to: params.to,
			subject: params.subject,
			body: params.isPlainText ? params.body.trim() : bodyHtml,
		},
	};
}

// ── draft_email (new email, not a reply) ───────────────────────────

export async function toolDraftEmail(
	env: Env,
	mailboxId: string,
	params: {
		to: string;
		subject: string;
		body: string;
		isPlainText?: boolean;
		runVerifyDraft?: boolean;
		/** Optional in_reply_to for create_draft style */
		in_reply_to?: string;
		/** Optional thread_id for create_draft style */
		thread_id?: string;
	},
): Promise<
	| { status: string; draftId: string; threadId?: string; message: string; warning?: string; draft?: Record<string, string> }
	| { error: string }
> {
	const stub = getMailboxStub(env, mailboxId);

	let processedBody = params.body.trim();
	let verifierWarning: string | undefined;
	if (params.runVerifyDraft) {
		// Drafts are human-reviewed before sending and send_* re-verifies,
		// so a verifier outage must not block saving.
		const verification = await verifyDraftDetailed(env, processedBody, { fallbackToOriginalOnFailure: true });
		processedBody = verification.body;
		if (!verification.verified) {
			verifierWarning = "Draft body could not be AI-verified and was saved unverified. It will be verified again if sent.";
		}
	}

	if (params.isPlainText) {
		processedBody = textToHtml(processedBody);
	}

	const draftId = crypto.randomUUID();

	// Resolve thread ID
	let resolvedThreadId = params.thread_id;
	if (!resolvedThreadId && params.in_reply_to) {
		const original = (await stub.getEmail(params.in_reply_to)) as EmailFull | null;
		resolvedThreadId = original?.thread_id || params.in_reply_to;
	}
	if (!resolvedThreadId) {
		resolvedThreadId = draftId;
	}

	await stub.createEmail(
		Folders.DRAFT,
		{
			id: draftId,
			subject: params.subject,
			sender: mailboxId.toLowerCase(),
			recipient: (params.to || "").toLowerCase(),
			date: new Date().toISOString(),
			body: processedBody,
			in_reply_to: params.in_reply_to || null,
			email_references: null,
			thread_id: resolvedThreadId,
		},
		[],
	);

	return {
		status: "draft_saved",
		draftId,
		threadId: resolvedThreadId,
		message: "Draft saved to Drafts folder. Review it and confirm to send.",
		...(verifierWarning ? { warning: verifierWarning } : {}),
		draft: {
			to: params.to,
			subject: params.subject,
			body: params.isPlainText ? params.body.trim() : processedBody,
		},
	};
}

// ── update_draft ───────────────────────────────────────────────────

export async function toolUpdateDraft(
	env: Env,
	mailboxId: string,
	params: {
		draftId: string;
		to?: string;
		subject?: string;
		bodyHtml?: string;
	},
): Promise<
	| { status: string; draftId: string; message: string }
	| { error: string }
> {
	const stub = getMailboxStub(env, mailboxId);

	const oldDraft = (await stub.getEmail(params.draftId)) as EmailFull | null;
	if (!oldDraft) {
		return { error: "Draft not found" };
	}

	// Verify the body BEFORE writing so a verifier failure leaves the
	// existing draft untouched.
	const rawBody = params.bodyHtml ?? oldDraft.body ?? "";
	const verifiedBody = await verifyDraft(env, rawBody);

	if (!verifiedBody) {
		return { error: "Draft verification failed — keeping existing draft unchanged. Please try again." };
	}

	// Update in place so the draft keeps a stable ID. Callers (agents and
	// the composer UI) hold on to the draft ID across edits; replacing the
	// row with a fresh UUID used to orphan that reference.
	const updated = (await stub.updateEmail(params.draftId, {
		subject: params.subject ?? oldDraft.subject,
		body: verifiedBody,
		recipient: (params.to ?? oldDraft.recipient).toLowerCase(),
	})) as EmailFull | null;

	if (!updated) {
		return { error: "Draft not found" };
	}

	return {
		status: "draft_updated",
		draftId: params.draftId,
		message: "Draft updated in Drafts folder.",
	};
}

// ── mark_email_read ────────────────────────────────────────────────

export async function toolMarkEmailRead(
	env: Env,
	mailboxId: string,
	emailId: string,
	read: boolean,
) {
	const stub = getMailboxStub(env, mailboxId);
	// The DO returns the updated email, or null when the ID does not exist.
	// Reporting success for a missing email used to make this a silent no-op.
	const updated = await stub.updateEmail(emailId, { read });
	if (!updated) {
		return { error: "Email not found", emailId };
	}
	return { status: "updated", emailId, read };
}

// ── move_email ─────────────────────────────────────────────────────

export async function toolMoveEmail(
	env: Env,
	mailboxId: string,
	emailId: string,
	folderId: string,
) {
	const stub = getMailboxStub(env, mailboxId);
	// Distinguish a missing email from a missing target folder: the DO's
	// UPDATE matches zero rows for a nonexistent ID and used to report success.
	const email = await stub.getEmail(emailId);
	if (!email) {
		return { error: "Email not found", emailId };
	}
	const success = await stub.moveEmail(emailId, folderId);
	if (success) {
		return { status: "moved", emailId, folder: folderId };
	}
	return { error: "Failed to move email", emailId, folderId };
}

// ── discard_draft ──────────────────────────────────────────────────

export async function toolDiscardDraft(
	env: Env,
	mailboxId: string,
	draftId: string,
) {
	const stub = getMailboxStub(env, mailboxId);
	const email = (await stub.getEmail(draftId)) as { folder_id?: string } | null;
	if (!email) {
		return { error: "Draft not found" };
	}
	if (email.folder_id !== Folders.DRAFT) {
		return { error: "Cannot discard: email is not a draft" };
	}
	await stub.deleteEmail(draftId);
	return { status: "discarded", draftId };
}

// ── delete_email ───────────────────────────────────────────────────

export async function toolDeleteEmail(
	env: Env,
	mailboxId: string,
	emailId: string,
) {
	const stub = getMailboxStub(env, mailboxId);
	const result = await stub.deleteEmail(emailId);
	if (result === null) {
		return { error: "Email not found", emailId };
	}
	return { status: "deleted", emailId };
}

// ── send_reply ─────────────────────────────────────────────────────

export async function toolSendReply(
	env: Env,
	mailboxId: string,
	params: {
		originalEmailId: string;
		to: string;
		subject: string;
		bodyHtml: string;
	},
): Promise<
	| { status: "sent"; messageId: string; message: string; warning?: string }
	| { error: string }
> {
	const stub = getMailboxStub(env, mailboxId);

	// Check send rate limit
	const rateLimitError = await (stub as unknown as RateLimitStub).checkSendRateLimit();
	if (rateLimitError) {
		return { error: rateLimitError };
	}

	const originalEmail = (await stub.getEmail(params.originalEmailId)) as EmailFull | null;
	if (!originalEmail) {
		return { error: "Original email not found" };
	}

	const { originalMsgId, references, threadId } = buildReferencesChain(originalEmail);
	const fromDomain = mailboxId.split("@")[1];
	if (!fromDomain) throw new Error("Invalid mailbox email address");
	const { messageId, outgoingMessageId } = generateMessageId(fromDomain);

	// Verify the reply. If the AI verifier is unavailable, preserve the
	// explicitly approved body rather than silently blocking SMTP delivery.
	// The verifier is a content-quality check, not the mailbox authorization gate.
	const verification = await verifyDraftDetailed(env, params.bodyHtml, {
		fallbackToOriginalOnFailure: true,
	});
	const sanitizedBody = verification.body;
	if (!sanitizedBody.trim()) {
		return { error: "Cannot send an empty email body." };
	}
	const verificationWarning = verification.verified
		? undefined
		: "AI draft verification was unavailable; the original body was sent unchanged. Check the configured verifier model/provider.";
	const quotedBlock = buildQuotedReplyBlock({
		date: originalEmail.date,
		sender: originalEmail.sender || params.to,
		body: originalEmail.body ?? undefined,
	});
	const fullBodyHtml = sanitizedBody + quotedBlock;

	try {
		await sendEmail(env, {
			to: params.to,
			from: mailboxId,
			subject: params.subject,
			html: fullBodyHtml,
			headers: {
				"Message-ID": "<" + outgoingMessageId + ">",
				...buildThreadingHeaders(originalMsgId, references),
			},
		});
	} catch (e) {
		console.error("Email send failed:", (e as Error).message);
		if (e instanceof SmtpDeliveryError && e.outcome === "unknown") return { error: e.message };
		return { error: `Failed to send reply before submission: ${(e as Error).message}` };
	}

	try {
		await stub.createEmail(
			Folders.SENT,
			{
				id: messageId,
				subject: params.subject,
				sender: mailboxId.toLowerCase(),
				recipient: params.to.toLowerCase(),
				date: new Date().toISOString(),
				body: fullBodyHtml,
				in_reply_to: originalMsgId,
				email_references:
					references.length > 0 ? JSON.stringify(references) : null,
				thread_id: threadId,
				message_id: outgoingMessageId,
			},
			[],
		);
	} catch (e) {
		console.error("Zoho accepted agent reply but Sent copy could not be saved:", e instanceof Error ? e.message : String(e));
		return {
			status: "sent",
			messageId,
			message: `Reply sent to ${params.to}`,
			warning: [verificationWarning, "Zoho accepted the reply, but Agentic Inbox could not save its Sent copy. Do not resend."].filter(Boolean).join(" "),
		};
	}

	return { status: "sent", messageId, message: `Reply sent to ${params.to}`, ...(verificationWarning ? { warning: verificationWarning } : {}) };
}

// ── send_email ─────────────────────────────────────────────────────

export async function toolSendEmail(
	env: Env,
	mailboxId: string,
	params: {
		to: string;
		subject: string;
		bodyHtml: string;
	},
): Promise<
	| { status: "sent"; messageId: string; message: string; warning?: string }
	| { error: string }
> {
	const stub = getMailboxStub(env, mailboxId);

	// Check send rate limit
	const rateLimitError = await (stub as unknown as RateLimitStub).checkSendRateLimit();
	if (rateLimitError) {
		return { error: rateLimitError };
	}

	const fromDomain = mailboxId.split("@")[1];
	if (!fromDomain) throw new Error("Invalid mailbox email address");
	const { messageId, outgoingMessageId } = generateMessageId(fromDomain);

	// Keep verification fail-closed for malformed/empty content, but do not
	// make SMTP availability depend on the optional AI proofreader. A human-
	// initiated send is already gated by mailbox permissions and rate limits.
	const verification = await verifyDraftDetailed(env, params.bodyHtml, {
		fallbackToOriginalOnFailure: true,
	});
	const sanitizedBody = verification.body;
	if (!sanitizedBody.trim()) {
		return { error: "Cannot send an empty email body." };
	}
	const verificationWarning = verification.verified
		? undefined
		: "AI draft verification was unavailable; the original body was sent unchanged. Check the configured verifier model/provider.";

	try {
		await sendEmail(env, {
			to: params.to,
			from: mailboxId,
			subject: params.subject,
			html: sanitizedBody,
			headers: { "Message-ID": "<" + outgoingMessageId + ">" },
		});
	} catch (e) {
		console.error("Email send failed:", (e as Error).message);
		if (e instanceof SmtpDeliveryError && e.outcome === "unknown") return { error: e.message };
		return { error: `Failed to send email before submission: ${(e as Error).message}` };
	}

	try {
		await stub.createEmail(
			Folders.SENT,
			{
				id: messageId,
				subject: params.subject,
				sender: mailboxId.toLowerCase(),
				recipient: params.to.toLowerCase(),
				date: new Date().toISOString(),
				body: sanitizedBody,
				in_reply_to: null,
				email_references: null,
				thread_id: messageId,
				message_id: outgoingMessageId,
			},
			[],
		);
	} catch (e) {
		console.error("Zoho accepted agent email but Sent copy could not be saved:", e instanceof Error ? e.message : String(e));
		return {
			status: "sent",
			messageId,
			message: `Email sent to ${params.to}`,
			warning: [verificationWarning, "Zoho accepted the email, but Agentic Inbox could not save its Sent copy. Do not resend."].filter(Boolean).join(" "),
		};
	}

	return { status: "sent", messageId, message: `Email sent to ${params.to}`, ...(verificationWarning ? { warning: verificationWarning } : {}) };
}
