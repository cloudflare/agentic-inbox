import api from "~/services/api";
import type { Attachment } from "~/types";

export type ComposeAttachment = File | Attachment;

export interface UploadAttachment {
	filename: string;
	type: string;
	disposition: "inline" | "attachment";
	contentId?: string;
	content: string;
}

function toBase64(blob: Blob) {
	return new Promise<string>((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(String(reader.result).split(",", 2)[1]);
		reader.onerror = () => reject(new Error("Could not read the attachment."));
		reader.readAsDataURL(blob);
	});
}

export async function prepareAttachments(
	mailboxId: string, emailId: string | undefined, items: ComposeAttachment[],
): Promise<UploadAttachment[]> {
	const files: UploadAttachment[] = [];
	for (const item of items) {
		if (item instanceof File) {
			files.push({
				filename: item.name, type: item.type || "application/octet-stream",
				disposition: "attachment", content: await toBase64(item),
			});
		} else {
			if (!emailId) throw new Error("Missing draft ID for attachment.");
			const blob = await api.getAttachment(mailboxId, emailId, item.id);
			if (blob.size !== item.size) throw new Error("Could not load the complete attachment.");
			files.push({
				filename: item.filename, type: item.mimetype, content: await toBase64(blob),
				disposition: item.disposition === "inline" ? "inline" : "attachment",
				contentId: item.content_id || undefined,
			});
		}
	}
	return files;
}
