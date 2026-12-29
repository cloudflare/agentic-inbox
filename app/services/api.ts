// Copyright (c) 2026 Cloudflare, Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import type { Email, Folder, Mailbox } from "~/types";
import type { UIMessage } from "ai";

const REQUEST_TIMEOUT_MS = 30_000;

export class ApiError extends Error {
	status: number;
	body: Record<string, unknown>;

	constructor(status: number, body: Record<string, unknown>) {
		super((body.error as string) || `Request failed: ${status}`);
		this.name = "ApiError";
		this.status = status;
		this.body = body;
	}
}

async function request<T>(
	url: string,
	options: RequestInit = {},
): Promise<T> {
	const controller = new AbortController();
	const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

	// Combine caller signal (e.g. TanStack Query abort) with our timeout signal
	const signal = options.signal
		? AbortSignal.any([options.signal, controller.signal])
		: controller.signal;

	try {
		const res = await fetch(url, {
			...options,
			signal,
			headers: {
				"Content-Type": "application/json",
				...(options.headers as Record<string, string>),
			},
		});

		if (!res.ok) {
			const body = await res.json().catch(() => ({}));
			throw new ApiError(res.status, body as Record<string, unknown>);
		}

		if (res.status === 204) return undefined as T;

		const contentType = res.headers.get("content-type") ?? "";
		if (contentType.includes("application/json")) {
			return res.json() as Promise<T>;
		}
		return res.blob() as unknown as T;
	} finally {
		clearTimeout(timeout);
	}
}

function get<T>(url: string, opts?: { params?: Record<string, string>; responseType?: string; signal?: AbortSignal }) {
	const query = opts?.params ? `?${new URLSearchParams(opts.params)}` : "";
	return request<T>(`${url}${query}`, {
		method: "GET",
		signal: opts?.signal,
		...(opts?.responseType === "blob" ? { headers: { Accept: "*/*" } } : {}),
	});
}

function post<T>(url: string, body?: unknown, opts?: { signal?: AbortSignal }) {
	return request<T>(url, {
		method: "POST",
		signal: opts?.signal,
		body: body != null ? JSON.stringify(body) : undefined,
	});
}

function put<T>(url: string, body?: unknown) {
	return request<T>(url, {
		method: "PUT",
		body: body != null ? JSON.stringify(body) : undefined,
	});
}

function del<T>(url: string) {
	return request<T>(url, { method: "DELETE" });
}

// ---------- Typed response shapes ----------

interface EmailListResponse {
	emails: Email[];
	totalCount: number;
}

export interface LlmProviderSettings { id:string; name:string; kind:"openai-compatible"|"openai-responses"|"openai-chat-completions"|"anthropic"; baseUrl:string; models:string[]; hasKey:boolean; apiKey?:string }
export interface LlmRoleTarget { providerId:string; model:string }
export interface AgentSkillResource { path:string; content:string; mediaType?:string }
export interface AgentSkillSettings {
 id:string; name:string; description:string; instructions:string; enabled:boolean; mode:"always"|"on-demand";
 resources?:AgentSkillResource[]; manifest?:Record<string,unknown>; source?:string;
}
export interface AiSettings {
 config:{providers:LlmProviderSettings[];routing:{chat:LlmRoleTarget;draft:LlmRoleTarget;verifier:LlmRoleTarget;scanner:LlmRoleTarget};fallbacks?:Partial<Record<"chat"|"draft"|"verifier"|"scanner",LlmRoleTarget[]>>;fallbackToWorkersAi:boolean};
 skills:AgentSkillSettings[];
}
export interface AgentConversation {
	id: string;
	title: string;
	createdAt: string;
	updatedAt: string;
}
export interface McpApiKeyMetadata {
	id: string;
	label: string;
	createdAt: string;
	lastUsedAt: string | null;
	revokedAt: string | null;
	status: "active" | "revoked";
	mailboxIds: string[];
}

// ---------- API client ----------

const api = {
	// AI providers and agent skills
	getAiSettings: () => get<AiSettings>("/api/v1/ai/config"),
	saveAiConfig: (config: AiSettings["config"]) => put<AiSettings["config"]>("/api/v1/ai/config", config),
	fetchProviderModels: (input:{kind:"openai-compatible"|"openai-responses"|"openai-chat-completions"|"anthropic";baseUrl:string;apiKey:string}) => post<{models:string[]}>("/api/v1/ai/models/fetch",input),
	testAiProvider: (input:{providerId:string;model:string}) => post<{ok:boolean;response?:string;error?:string}>("/api/v1/ai/test",input),
	saveAgentSkills: (skills:AgentSkillSettings[]) => put<{skills:AgentSkillSettings[]}>("/api/v1/ai/skills",skills),

	// MCP API-key management. The returned secret is shown only at creation/regeneration.
	listMcpKeys: () => get<{ keys: McpApiKeyMetadata[] }>("/api/v1/mcp/keys"),
	createMcpKey: (label: string, mailboxIds: string[]) => post<{ key: string; keyInfo: McpApiKeyMetadata }>("/api/v1/mcp/keys", { label, mailboxIds }),
	regenerateMcpKey: (id: string) => post<{ key: string; keyInfo: McpApiKeyMetadata }>(`/api/v1/mcp/keys/${encodeURIComponent(id)}/regenerate`),
	revokeMcpKey: (id: string) => del<void>(`/api/v1/mcp/keys/${encodeURIComponent(id)}`),

	// Agent conversations
	listAgentConversations: (mailboxId: string) => get<{ conversations: AgentConversation[] }>(`/api/v1/mailboxes/${encodeURIComponent(mailboxId)}/agent/conversations`),
	getAgentConversationHistory: (mailboxId: string, id: string) => get<{ messages: UIMessage[] }>(`/api/v1/mailboxes/${encodeURIComponent(mailboxId)}/agent/conversations/${encodeURIComponent(id)}/history`),
	createAgentConversation: (mailboxId: string, title?: string) => post<AgentConversation>(`/api/v1/mailboxes/${encodeURIComponent(mailboxId)}/agent/conversations`, title ? { title } : {}),
	renameAgentConversation: (mailboxId: string, id: string, title: string) => put<AgentConversation>(`/api/v1/mailboxes/${encodeURIComponent(mailboxId)}/agent/conversations/${encodeURIComponent(id)}`, { title }),
	touchAgentConversation: (mailboxId: string, id: string) => post<void>(`/api/v1/mailboxes/${encodeURIComponent(mailboxId)}/agent/conversations/${encodeURIComponent(id)}/touch`),
	clearAgentConversation: (mailboxId: string, id: string) => post<void>(`/api/v1/mailboxes/${encodeURIComponent(mailboxId)}/agent/conversations/${encodeURIComponent(id)}/clear`),
	deleteAgentConversation: (mailboxId: string, id: string) => del<void>(`/api/v1/mailboxes/${encodeURIComponent(mailboxId)}/agent/conversations/${encodeURIComponent(id)}`),
	deleteAllAgentConversations: (mailboxId: string) => del<{ ok: boolean; deleted: number }>(`/api/v1/mailboxes/${encodeURIComponent(mailboxId)}/agent/conversations`),

	// Config
	getConfig: () =>
		get<{ domains: string[]; emailAddresses: string[]; notificationEmail: string }>("/api/v1/config"),

	// Mailboxes
	listMailboxes: () => get<Mailbox[]>("/api/v1/mailboxes"),
	createMailbox: (email: string, name: string, settings?: unknown) =>
		post<Mailbox>("/api/v1/mailboxes", { email, name, settings }),
	getMailbox: (mailboxId: string) =>
		get<Mailbox>(`/api/v1/mailboxes/${mailboxId}`),
	updateMailbox: (mailboxId: string, settings: unknown) =>
		put<Mailbox>(`/api/v1/mailboxes/${mailboxId}`, { settings }),
	deleteMailbox: (mailboxId: string) =>
		del<void>(`/api/v1/mailboxes/${mailboxId}`),

	// Emails
	listEmails: (mailboxId: string, params: Record<string, string>, opts?: { signal?: AbortSignal }) =>
		get<EmailListResponse | Email[]>(`/api/v1/mailboxes/${mailboxId}/emails`, { params, signal: opts?.signal }),
	sendEmail: (mailboxId: string, email: unknown) =>
		post<void>(`/api/v1/mailboxes/${mailboxId}/emails`, email),
	getEmail: (mailboxId: string, id: string, opts?: { signal?: AbortSignal }) =>
		get<Email>(`/api/v1/mailboxes/${mailboxId}/emails/${id}`, { signal: opts?.signal }),
	updateEmail: (mailboxId: string, id: string, data: unknown) =>
		put<Email>(`/api/v1/mailboxes/${mailboxId}/emails/${id}`, data),
	deleteEmail: (mailboxId: string, id: string) =>
		del<void>(`/api/v1/mailboxes/${mailboxId}/emails/${id}`),
	moveEmail: (mailboxId: string, id: string, folderId: string) =>
		post<void>(`/api/v1/mailboxes/${mailboxId}/emails/${id}/move`, { folderId }),
	getThread: (mailboxId: string, threadId: string, opts?: { signal?: AbortSignal }) =>
		get<Email[]>(`/api/v1/mailboxes/${mailboxId}/threads/${threadId}`, { signal: opts?.signal }),
	markThreadRead: (mailboxId: string, threadId: string) =>
		post<void>(`/api/v1/mailboxes/${mailboxId}/threads/${threadId}/read`),
	getAttachment: (mailboxId: string, emailId: string, attachmentId: string) =>
		get<Blob>(`/api/v1/mailboxes/${mailboxId}/emails/${emailId}/attachments/${attachmentId}`, { responseType: "blob" }),
	saveDraft: (
		mailboxId: string,
		draft: {
			to?: string;
			cc?: string;
			bcc?: string;
			subject?: string;
			body: string;
			in_reply_to?: string;
			thread_id?: string;
			draft_id?: string;
		},
	) => post<{ draft_id: string }>(`/api/v1/mailboxes/${mailboxId}/drafts`, draft),
	replyToEmail: (mailboxId: string, emailId: string, email: unknown) =>
		post<void>(`/api/v1/mailboxes/${mailboxId}/emails/${emailId}/reply`, email),
	forwardEmail: (mailboxId: string, emailId: string, email: unknown) =>
		post<void>(`/api/v1/mailboxes/${mailboxId}/emails/${emailId}/forward`, email),

	// Folders
	listFolders: (mailboxId: string) =>
		get<Folder[]>(`/api/v1/mailboxes/${mailboxId}/folders`),
	createFolder: (mailboxId: string, name: string) =>
		post<Folder>(`/api/v1/mailboxes/${mailboxId}/folders`, { name }),
	updateFolder: (mailboxId: string, id: string, name: string) =>
		put<Folder>(`/api/v1/mailboxes/${mailboxId}/folders/${id}`, { name }),
	deleteFolder: (mailboxId: string, id: string) =>
		del<void>(`/api/v1/mailboxes/${mailboxId}/folders/${id}`),

	// Search
	searchEmails: (mailboxId: string, params: Record<string, string>) =>
		get<EmailListResponse | Email[]>(`/api/v1/mailboxes/${mailboxId}/search`, { params }),
};

export default api;
