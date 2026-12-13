// Copyright (c) 2026 Cloudflare, Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { Badge, Button, Loader, Tooltip } from "@cloudflare/kumo";
import {
	ArrowUpIcon,
	RobotIcon,
	TrashIcon,
	UserIcon,
	EnvelopeSimpleIcon,
	MagnifyingGlassIcon,
	PaperPlaneTiltIcon,
	EyeIcon,
	ArrowBendUpLeftIcon,
	WrenchIcon,
	CheckCircleIcon,
	StopIcon,
	PencilSimpleIcon,
	PlusIcon,
} from "@phosphor-icons/react";
import { useCallback, useEffect, useRef, useState } from "react";
import api, { type AgentConversation } from "~/services/api";
import { useParams } from "react-router";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { useUIStore } from "~/hooks/useUIStore";
import type { UIMessage } from "ai";

const TOOL_LABELS: Record<string, { label: string; icon: React.ReactNode }> = {
	list_emails: {
		label: "Fetching emails",
		icon: <EnvelopeSimpleIcon size={14} weight="bold" />,
	},
	get_email: {
		label: "Reading email",
		icon: <EyeIcon size={14} weight="bold" />,
	},
	get_thread: {
		label: "Loading thread",
		icon: <ArrowBendUpLeftIcon size={14} weight="bold" />,
	},
	search_emails: {
		label: "Searching",
		icon: <MagnifyingGlassIcon size={14} weight="bold" />,
	},
	draft_email: {
		label: "Drafting email",
		icon: <PaperPlaneTiltIcon size={14} weight="bold" />,
	},
	draft_reply: {
		label: "Drafting reply",
		icon: <PaperPlaneTiltIcon size={14} weight="bold" />,
	},
	discard_draft: {
		label: "Discarding draft",
		icon: <TrashIcon size={14} weight="bold" />,
	},
	mark_email_read: {
		label: "Updating status",
		icon: <CheckCircleIcon size={14} weight="bold" />,
	},
	move_email: {
		label: "Moving email",
		icon: <EnvelopeSimpleIcon size={14} weight="bold" />,
	},
	load_skill: {
		label: "Loading skill",
		icon: <WrenchIcon size={14} weight="bold" />,
	},
	save_skill: {
		label: "Saving skill",
		icon: <WrenchIcon size={14} weight="bold" />,
	},
};

function ToolCallBadge({
	toolName,
	state,
}: {
	toolName: string;
	state: string;
}) {
	const info = TOOL_LABELS[toolName] || {
		label: toolName,
		icon: <WrenchIcon size={14} weight="bold" />,
	};
	const isDone =
		state === "output-available" ||
		state === "result" ||
		state === "output-error";

	return (
		<div className="flex items-center gap-1.5 py-1 px-2 rounded bg-kumo-fill/50 text-xs">
			<span className="text-kumo-brand">{info.icon}</span>
			<span className="text-kumo-strong">{info.label}</span>
			{isDone ? (
				<CheckCircleIcon
					size={12}
					weight="fill"
					className="text-kumo-success ml-auto"
				/>
			) : (
				<Loader size="sm" className="ml-auto" />
			)}
		</div>
	);
}

function getToolNameFromPart(part: UIMessage["parts"][number]): string | null {
	if (part.type === "dynamic-tool") return (part as any).toolName ?? null;
	if (part.type.startsWith("tool-")) return part.type.replace("tool-", "");
	return null;
}

function hasDraftReplyTool(message: UIMessage): boolean {
	return message.parts.some((part) => {
		const toolName = getToolNameFromPart(part);
		return toolName === "draft_reply";
	});
}

function DraftActions({
	onEdit,
	disabled,
}: {
	onEdit: () => void;
	disabled: boolean;
}) {
	return (
		<div className="flex gap-1.5 mt-1">
			<Button
				variant="primary"
				size="sm"
				icon={<PencilSimpleIcon size={14} />}
				onClick={onEdit}
				disabled={disabled}
			>
				Edit & send in composer
			</Button>
		</div>
	);
}

function MessageBubble({
	message,
	onAction,
	isStreaming,
}: {
	message: UIMessage;
	onAction?: (action: string) => void;
	isStreaming: boolean;
}) {
	const isUser = message.role === "user";

	return (
		<div
			className={`flex gap-2 ${isUser ? "flex-row-reverse" : "flex-row"}`}
		>
			<div
				className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full ${
					isUser
						? "bg-kumo-brand text-kumo-inverse"
						: "bg-kumo-fill text-kumo-default"
				}`}
			>
				{isUser ? (
					<UserIcon size={12} weight="bold" />
				) : (
					<RobotIcon size={12} weight="bold" />
				)}
			</div>
			<div
				className={`flex flex-col gap-1 max-w-[85%] min-w-0 ${
					isUser ? "items-end" : "items-start"
				}`}
			>
				{message.parts.map((part, i) => {
					const key = `${message.id}-part-${i}`;
					if (part.type === "text" && part.text.trim()) {
						return (
							<div
								key={key}
								className={`rounded-lg px-3 py-2 text-[13px] leading-relaxed break-words overflow-wrap-anywhere ${
									isUser
										? "bg-kumo-brand text-kumo-inverse rounded-br-sm"
										: "bg-kumo-elevated text-kumo-default border border-kumo-line rounded-bl-sm overflow-hidden"
								}`}
							>
								{isUser ? (
									part.text
								) : (
									<Markdown
										remarkPlugins={[remarkGfm]}
										components={{
											a: ({ href, children }) => (
												<a
													href={href}
													target="_blank"
													rel="noopener noreferrer"
													style={{
														color: "var(--color-link)",
														textDecoration: "underline",
													}}
												>
													{children}
												</a>
											),
											p: ({ children }) => (
												<p className="mb-2 last:mb-0">
													{children}
												</p>
											),
											strong: ({ children }) => (
												<strong className="font-semibold">
													{children}
												</strong>
											),
											ul: ({ children }) => (
												<ul className="list-disc pl-4 mb-2 last:mb-0 space-y-0.5">
													{children}
												</ul>
											),
											ol: ({ children }) => (
												<ol className="list-decimal pl-4 mb-2 last:mb-0 space-y-0.5">
													{children}
												</ol>
											),
											li: ({ children }) => (
												<li>{children}</li>
											),
											h1: ({ children }) => (
												<h3 className="font-semibold text-sm mb-1">
													{children}
												</h3>
											),
											h2: ({ children }) => (
												<h4 className="font-semibold text-[13px] mb-1">
													{children}
												</h4>
											),
											h3: ({ children }) => (
												<h5 className="font-semibold text-[13px] mb-0.5">
													{children}
												</h5>
											),
											code: ({ children }) => (
												<code className="bg-kumo-fill px-1 py-0.5 rounded text-[12px]">
													{children}
												</code>
											),
											table: ({ children }) => (
												<div className="overflow-x-auto my-2">
													<table className="w-full text-xs border-collapse">
														{children}
													</table>
												</div>
											),
											thead: ({ children }) => (
												<thead className="border-b border-kumo-line bg-kumo-fill/30">
													{children}
												</thead>
											),
											th: ({ children }) => (
												<th className="text-left px-2 py-1 font-semibold text-kumo-strong">
													{children}
												</th>
											),
											td: ({ children }) => (
												<td className="px-2 py-1 border-b border-kumo-line/50">
													{children}
												</td>
											),
										}}
									>
										{part.text}
									</Markdown>
								)}
							</div>
						);
					}
					const toolName = getToolNameFromPart(part);
					if (toolName) {
						return (
							<ToolCallBadge
								key={key}
								toolName={toolName}
								state={(part as any).state ?? "running"}
							/>
						);
					}
					return null;
				})}
				{/* Show action buttons for draft replies */}
				{!isUser && hasDraftReplyTool(message) && onAction && (
					<DraftActions
						onEdit={() => onAction("edit")}
						disabled={isStreaming}
					/>
				)}
			</div>
		</div>
	);
}

function AgentChatConnected({
	mailboxId,
	useAgent,
	useAgentChat,
}: {
	mailboxId: string;
	useAgent: typeof import("agents/react").useAgent;
	useAgentChat: typeof import("@cloudflare/ai-chat/react").useAgentChat;
}) {
	const scrollRef = useRef<HTMLDivElement>(null);
	const inputRef = useRef<HTMLTextAreaElement>(null);
	const [inputValue, setInputValue] = useState("");
	const [activeConversationId, setActiveConversationId] = useState("inbox");
	const [conversations, setConversations] = useState<AgentConversation[]>([]);
	const [historySearch, setHistorySearch] = useState("");
	const [historyLoading, setHistoryLoading] = useState(true);
	const { startCompose } = useUIStore();

	const agentName = activeConversationId === "inbox"
		? mailboxId
		: `${mailboxId}::${activeConversationId}`;
	const activeConversationIdRef = useRef(activeConversationId);
	activeConversationIdRef.current = activeConversationId;
	const historySyncSequenceRef = useRef(0);
	const setMessagesRef = useRef<((messages: UIMessage[]) => void) | null>(null);
	const agent = useAgent({ agent: "EmailAgent", name: agentName });
	const syncServerHistory = useCallback((conversationId = activeConversationIdRef.current) => {
		const sequence = ++historySyncSequenceRef.current;
		void api.getAgentConversationHistory(mailboxId, conversationId).then(({ messages: storedMessages }) => {
			if (sequence !== historySyncSequenceRef.current || activeConversationIdRef.current !== conversationId) return;
			setMessagesRef.current?.(storedMessages);
		}).catch((historyError) => {
			console.warn("Could not synchronize durable agent conversation history:", historyError);
		});
	}, [mailboxId]);
	const { messages, sendMessage, status, setMessages, stop, error } =
		useAgentChat({ agent, onTurnEnd: () => syncServerHistory() });
	setMessagesRef.current = setMessages;
	const isStreaming = status === "streaming" || status === "submitted";
	const safeChatError = error
		? error.message.replace(/(bearer\\s+)[^\\s]+/gi, "$1[redacted]").slice(0, 280)
		: null;

	// The cleanup closes over the stop callback for this conversation. When
	// agentName changes React runs it before the next effect, aborting the old
	// stream rather than allowing its late chunks to bleed into the new chat.
	useEffect(() => {
		const stopThisConversation = stop;
		return () => {
			void stopThisConversation().catch((error) => {
				console.warn("Could not stop the previous conversation stream:", error);
			});
		};
		// stop is intentionally captured per agentName, not re-bound per render.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [agentName]);

	useEffect(() => {
		syncServerHistory(activeConversationId);
	}, [activeConversationId, syncServerHistory]);

	useEffect(() => {
		let cancelled = false;
		api.listAgentConversations(mailboxId).then(({ conversations: items }) => {
			if (cancelled) return;
			setConversations(items);
			if (!items.some((item) => item.id === activeConversationId)) {
				setActiveConversationId(items[0]?.id ?? "inbox");
			}
		}).catch((error) => {
			console.error("Could not load agent chat history:", error);
		}).finally(() => {
			if (!cancelled) setHistoryLoading(false);
		});
		return () => { cancelled = true; };
	}, [mailboxId]);

	const currentConversation = conversations.find((item) => item.id === activeConversationId);

	const startNewChat = async () => {
		try {
			const conversation = await api.createAgentConversation(mailboxId);
			setConversations((old) => [conversation, ...old]);
			setActiveConversationId(conversation.id);
			setInputValue("");
		} catch (error) {
			console.error("Could not create a new chat:", error);
		}
	};

	const renameChat = async (conversation: AgentConversation) => {
		const title = window.prompt("Rename conversation", conversation.title)?.trim();
		if (!title || title === conversation.title) return;
		try {
			const updated = await api.renameAgentConversation(mailboxId, conversation.id, title.slice(0, 80));
			setConversations((old) => old.map((item) => item.id === conversation.id ? { ...item, ...updated } : item));
		} catch (error) {
			window.alert(error instanceof Error ? error.message : "Could not rename conversation.");
		}
	};

	const deleteChat = async (conversation: AgentConversation) => {
		const isInbox = conversation.id === "inbox";
		if (!window.confirm(isInbox ? "Clear the Inbox assistant chat history?" : `Delete "${conversation.title}" and its messages?`)) return;
		try {
			await api.deleteAgentConversation(mailboxId, conversation.id);
			if (isInbox) {
				setMessages([]);
			} else {
				setConversations((old) => old.filter((item) => item.id !== conversation.id));
				if (activeConversationId === conversation.id) setActiveConversationId("inbox");
			}
		} catch (error) {
			window.alert(error instanceof Error ? error.message : "Could not delete conversation.");
		}
	};

	const clearCurrentChat = async () => {
		if (!window.confirm("Clear this conversation's messages?")) return;
		try {
			await api.clearAgentConversation(mailboxId, activeConversationId);
			setMessages([]);
		} catch (error) {
			window.alert(error instanceof Error ? error.message : "Could not clear conversation.");
		}
	};

	const clearAllChats = async () => {
		if (!window.confirm("Delete all chat history? This clears every conversation, including the Inbox assistant history.")) return;
		try {
			await api.deleteAllAgentConversations(mailboxId);
			setConversations((old) => old.filter((item) => item.id === "inbox"));
			setActiveConversationId("inbox");
			setMessages([]);
		} catch (error) {
			window.alert(error instanceof Error ? error.message : "Could not clear chat history.");
		}
	};

	const sendChatMessage = (text: string) => {
		const value = text.trim();
		if (!value || isStreaming) return;
		sendMessage({ text: value });
		void (async () => {
			try {
				if (currentConversation?.title === "New chat") {
					const title = value.replace(/\s+/g, " ").slice(0, 56);
					const updated = await api.renameAgentConversation(mailboxId, activeConversationId, title || "New chat");
					setConversations((old) => old.map((item) => item.id === activeConversationId ? { ...item, ...updated } : item));
				} else {
					await api.touchAgentConversation(mailboxId, activeConversationId);
					setConversations((old) => old.map((item) => item.id === activeConversationId ? { ...item, updatedAt: new Date().toISOString() } : item));
				}
			} catch (error) {
				console.error("Could not update conversation metadata:", error);
			}
		})();
	};

	useEffect(() => {
		const el = scrollRef.current;
		if (el) el.scrollTop = el.scrollHeight;
	}, [messages]);

	useEffect(() => {
		inputRef.current?.focus();
	}, []);

	const handleSend = () => {
		const text = inputValue.trim();
		if (!text || isStreaming) return;
		setInputValue("");
		sendChatMessage(text);
		if (inputRef.current) inputRef.current.style.height = "auto";
	};

	const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
		if (e.key === "Enter" && !e.shiftKey) {
			e.preventDefault();
			handleSend();
		}
	};

	const suggestedPrompts = [
		"Show me the latest inbox emails",
		"Any unread emails?",
		"Draft a response to the latest email",
	];

	return (
		<div className="flex flex-col h-full">
			{/* Header and persistent conversation history */}
			<div className="shrink-0 border-b border-kumo-line px-3 py-2 space-y-2">
				<div className="flex items-center justify-between gap-2">
					<div className="flex items-center gap-2 min-w-0">
						<Badge variant="beta">AI</Badge>
						<span className="truncate text-xs text-kumo-subtle">Email Agent</span>
						{isStreaming && <Loader size="sm" />}
					</div>
					<Button size="xs" variant="secondary" icon={<PlusIcon size={13} />} onClick={() => void startNewChat()}>New chat</Button>
				</div>
				<div className="flex items-center gap-2">
					<div className="relative min-w-0 flex-1">
						<MagnifyingGlassIcon size={13} className="absolute left-2 top-1/2 -translate-y-1/2 text-kumo-subtle" />
						<input value={historySearch} onChange={(event) => setHistorySearch(event.target.value)} placeholder="Search chats" aria-label="Search chat history" className="w-full rounded-md border border-kumo-line bg-kumo-control py-1.5 pl-7 pr-2 text-xs text-kumo-default placeholder:text-kumo-subtle" />
					</div>
					<Button size="xs" variant="ghost" onClick={() => void clearAllChats()}>Clear all</Button>
				</div>
				<div className="max-h-28 overflow-y-auto space-y-1" aria-label="Chat history">
					{historyLoading ? (
						<p className="px-2 py-1 text-[11px] text-kumo-subtle">Loading conversations…</p>
					) : conversations.filter((item) => item.title.toLowerCase().includes(historySearch.toLowerCase())).length === 0 ? (
						<p className="px-2 py-1 text-[11px] text-kumo-subtle">No matching conversations.</p>
					) : conversations.filter((item) => item.title.toLowerCase().includes(historySearch.toLowerCase())).map((item) => (
						<div key={item.id} className={`group flex items-center gap-1 rounded-md px-2 py-1 ${activeConversationId === item.id ? "bg-kumo-fill" : "hover:bg-kumo-tint"}`}>
							<button type="button" onClick={() => setActiveConversationId(item.id)} className="min-w-0 flex-1 truncate text-left text-[11px] text-kumo-default">{item.title}</button>
							<button type="button" onClick={() => void renameChat(item)} aria-label={`Rename ${item.title}`} className="rounded p-1 text-kumo-subtle opacity-60 hover:bg-kumo-fill hover:text-kumo-default"><PencilSimpleIcon size={12} /></button>
							<button type="button" onClick={() => void deleteChat(item)} aria-label={item.id === "inbox" ? "Clear Inbox assistant history" : `Delete ${item.title}`} className="rounded p-1 text-kumo-subtle opacity-60 hover:bg-kumo-fill hover:text-kumo-error"><TrashIcon size={12} /></button>
						</div>
					))}
				</div>
				<div className="flex items-center justify-between gap-2">
					<span className="truncate text-[10px] text-kumo-subtle">Chat: {currentConversation?.title ?? "Inbox assistant"}</span>
					{messages.length > 0 && (
						<Tooltip content="Clear current chat" asChild>
							<Button variant="ghost" shape="square" size="xs" icon={<TrashIcon size={13} />} onClick={() => void clearCurrentChat()} aria-label="Clear current chat" />
						</Tooltip>
					)}
				</div>
			</div>

			{/* Messages */}
			<div ref={scrollRef} className="flex-1 overflow-y-auto px-3 py-4">
				{messages.length === 0 ? (
					<div className="flex flex-col items-center justify-center h-full gap-4">
						<div className="flex h-12 w-12 items-center justify-center rounded-xl bg-kumo-brand/10">
							<RobotIcon
								size={24}
								weight="duotone"
								className="text-kumo-brand"
							/>
						</div>
						<p className="text-xs text-kumo-subtle text-center leading-relaxed px-4">
							I can read emails, search conversations, and draft
							replies. You can also teach me reusable workflows and ask me to save them as skills.
						</p>
						<div className="flex flex-col gap-1.5 w-full">
							{suggestedPrompts.map((prompt) => (
								<button
									key={prompt}
									type="button"
									onClick={() =>
										sendChatMessage(prompt)
									}
									className="text-left px-3 py-2 rounded-lg border border-kumo-line text-xs text-kumo-strong hover:bg-kumo-tint hover:border-kumo-fill-hover transition-colors cursor-pointer bg-transparent"
								>
									{prompt}
								</button>
							))}
						</div>
					</div>
				) : (
					<div className="flex flex-col gap-3">
						{messages.map((msg) => (
							<MessageBubble
								key={msg.id}
								message={msg}
								isStreaming={isStreaming}
							onAction={(action) => {
								if (action === "edit") {
										// Extract draft data from the draft_reply tool result
										let draftData: {
											to?: string;
											subject?: string;
											body?: string;
											id?: string;
										} | null = null;
										for (const part of msg.parts) {
											if (
												(part as any).toolName === "draft_reply" &&
												(part as any).result
											) {
												draftData = (part as any).result;
												break;
											}
										}
										if (draftData) {
											const draftEmail = {
												id: draftData.id || "",
												subject: draftData.subject || "",
												sender: mailboxId,
												recipient: draftData.to || "",
												date: new Date().toISOString(),
												read: true,
												starred: false,
												body: draftData.body || "",
											};
											startCompose({
												mode: "reply",
												originalEmail: null,
												draftEmail,
											});
										} else {
											sendMessage({
												text: "Let me edit this draft first. Show me what you have so I can modify it.",
											});
										}
									}
								}}
							/>
						))}
						{isStreaming && (
							<div className="flex gap-2">
								<div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-kumo-fill text-kumo-default">
									<RobotIcon size={12} weight="bold" />
								</div>
								<div className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-kumo-elevated border border-kumo-line rounded-bl-sm">
									<Loader size="sm" />
									<span className="text-xs text-kumo-subtle">
										Thinking...
									</span>
								</div>
							</div>
						)}
					</div>
				)}
				{error && !isStreaming && (
					<div role="alert" className="mx-1 mt-3 rounded-lg border border-kumo-error/30 bg-kumo-error/5 px-3 py-2 text-xs text-kumo-error">
						<p className="font-medium">The AI request failed.</p>
						<p className="mt-1 break-words">{safeChatError || "The provider ended the response unexpectedly."}</p>
					<p className="mt-1 text-kumo-subtle">Check Settings → AI Configuration: verify the provider API key, API type, and selected model.</p>
					<button type="button" className="mt-2 underline" onClick={() => void sendMessage({ text: "Please retry my previous request." })}>Retry</button>
					</div>
				)}
			</div>

			{/* Input */}
			<div className="shrink-0 border-t border-kumo-line px-3 py-2">
				{isStreaming ? (
					<div className="flex justify-center">
						<Button
							variant="secondary"
							size="sm"
							icon={<StopIcon size={14} weight="fill" />}
							onClick={() => stop()}
						>
							Stop generating
						</Button>
					</div>
				) : (
					<div className="flex items-end gap-1.5">
						<textarea
							ref={inputRef}
							id="agent-chat-input"
							name="agent-chat-input"
							value={inputValue}
							onChange={(e) => setInputValue(e.target.value)}
							onKeyDown={handleKeyDown}
							placeholder="Ask or teach your email agent..."
							rows={1}
							aria-label="Chat message input"
							className="flex-1 resize-none rounded-lg border border-kumo-line bg-kumo-control px-3 py-2 text-xs text-kumo-default placeholder:text-kumo-subtle focus:outline-none focus:ring-1 focus:ring-kumo-ring min-h-[36px] max-h-[100px]"
							style={{ height: "auto", overflow: "hidden" }}
							onInput={(e) => {
								const t = e.target as HTMLTextAreaElement;
								t.style.height = "auto";
								t.style.height = `${Math.min(t.scrollHeight, 100)}px`;
								t.style.overflow =
									t.scrollHeight > 100 ? "auto" : "hidden";
							}}
						/>
						<Button
							variant="primary"
							shape="square"
							size="sm"
							disabled={!inputValue.trim()}
							icon={<ArrowUpIcon size={14} weight="bold" />}
							onClick={handleSend}
							aria-label="Send message"
						/>
					</div>
				)}
			</div>
		</div>
	);
}

export default function AgentPanel() {
	const { mailboxId } = useParams<{ mailboxId: string }>();
	const [hooks, setHooks] = useState<{
		useAgent: typeof import("agents/react").useAgent;
		useAgentChat: typeof import("@cloudflare/ai-chat/react").useAgentChat;
	} | null>(null);

	const [loadError, setLoadError] = useState<string | null>(null);

	useEffect(() => {
		Promise.all([
			import("agents/react"),
			import("@cloudflare/ai-chat/react"),
		]).then(([a, c]) =>
			setHooks({
				useAgent: a.useAgent,
				useAgentChat: c.useAgentChat,
			}),
		).catch((err) => {
			console.error("Failed to load agent modules:", err);
			setLoadError("Failed to connect to agent. Reload to retry.");
		});
	}, []);

	if (loadError) {
		return (
			<div className="flex flex-col items-center justify-center h-full gap-2 px-4 text-center">
				<span className="text-xs text-kumo-error">{loadError}</span>
			</div>
		);
	}

	if (!hooks) {
		return (
			<div className="flex flex-col items-center justify-center h-full gap-2">
				<Loader size="base" />
				<span className="text-xs text-kumo-subtle">
					Connecting...
				</span>
			</div>
		);
	}

	return (
		<AgentChatConnected
			mailboxId={mailboxId ?? "default"}
			useAgent={hooks.useAgent}
			useAgentChat={hooks.useAgentChat}
		/>
	);
}
