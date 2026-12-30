// Copyright (c) 2026 Cloudflare, Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0
// Modified by the satoru-labs/agentic-inbox contributors.

/**
 * Email sending via Cloudflare Email Service binding.
 *
 * Uses the `send_email` Worker binding (`env.EMAIL.send()`) to send emails.
 *
 * See: https://developers.cloudflare.com/email-service/api/send-emails/workers-api/
 */

import type { OutgoingAttachment } from "./lib/schemas";
import { stripHtmlToText } from "./lib/email-helpers";

export interface SendEmailParams {
	to: string | string[];
	from: string | { email: string; name: string };
	subject: string;
	html?: string;
	text?: string;
	cc?: string | string[];
	bcc?: string | string[];
	replyTo?: string | { email: string; name: string };
	attachments?: OutgoingAttachment[];
	headers?: Record<string, string>;
}

/**
 * Send an email using the Cloudflare Email Service binding.
 *
 * @param binding  - The `EMAIL` SendEmail binding from env
 * @param params   - Email parameters (to, from, subject, body, etc.)
 * @returns The send result with messageId
 * @throws On validation or delivery errors (error has `.code` property)
 */
export async function sendEmail(
	binding: SendEmail,
	params: SendEmailParams,
): Promise<{ messageId: string }> {
	const attachments = params.attachments?.map((att): EmailAttachment => {
		const { content, filename, type } = att;
		if (att.disposition === "inline") {
			if (!att.contentId) throw new Error("Inline attachment requires a content ID");
			return { content, filename, type, disposition: "inline", contentId: att.contentId };
		}
		return { content, filename, type, disposition: "attachment" };
	});
	const text = params.text || (params.html ? stripHtmlToText(params.html) : undefined);
	return binding.send({ ...params, text, attachments });
}
