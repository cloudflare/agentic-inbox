// Copyright (c) 2026 Cloudflare, Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0
// Modified by the satoru-labs/agentic-inbox contributors.

import type { OutgoingAttachment } from "./schemas";
import type { Env } from "../types";

export interface StoredAttachment {
	id: string;
	email_id: string;
	filename: string;
	mimetype: string;
	size: number;
	content_id: string | null;
	disposition: string;
}

export async function removeAttachments(
	bucket: Env["BUCKET"],
	emailId: string,
	files: Pick<StoredAttachment, "id" | "filename">[],
) {
	if (files.length) {
		await bucket.delete(files.map(file => `attachments/${emailId}/${file.id}/${file.filename}`));
	}
}

/**
 * Store the same bytes that will be submitted to the email binding.
 */
export async function storeAttachments(
	bucket: Env["BUCKET"],
	emailId: string,
	attachments?: OutgoingAttachment[],
): Promise<StoredAttachment[]> {
	if (!attachments?.length) return [];

	const results: StoredAttachment[] = [];
	for (const att of attachments) {
		const attachmentId = crypto.randomUUID();
		// Sanitize filename to prevent path traversal in R2 keys
		const safeFilename = (att.filename || "untitled").replace(/[\/\\:*?"<>|\x00-\x1f]/g, "_");
		const key = `attachments/${emailId}/${attachmentId}/${safeFilename}`;
		try {
			await bucket.put(key, att.content);
		} catch (error) {
			await removeAttachments(bucket, emailId, results);
			throw error;
		}
		results.push({
			id: attachmentId,
			email_id: emailId,
			filename: safeFilename,
			mimetype: att.type,
			size: att.content.byteLength,
			content_id: att.contentId || null,
			disposition: att.disposition,
		});
	}
	return results;
}
