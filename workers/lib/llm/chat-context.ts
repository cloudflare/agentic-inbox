import type { UIMessage } from "ai";

const MAX_COMPLETED_TURNS = 8;
const MAX_MODEL_MESSAGES = 20;
const MAX_CONTEXT_CHARS = 40_000;

function serializedSize(message: UIMessage): number | null {
  try {
    return JSON.stringify(message).length;
  } catch {
    return null;
  }
}

/**
 * Build a bounded, turn-aware context from the durable UI transcript.
 *
 * A trailing run of user messages without an assistant reply is treated as
 * unsatisfied/stale input from a desynchronized client. Keep only its newest
 * message so an old request cannot hijack the next turn. Completed turns keep
 * their assistant messages and tool parts intact, and are trimmed atomically.
 */
export function buildChatModelContext(messages: readonly UIMessage[]): UIMessage[] {
  const completedTurns: UIMessage[][] = [];
  let pendingUser: UIMessage | null = null;

  for (const message of messages) {
    if (message.role === "user") {
      // A later user send supersedes older unanswered client-side history.
      pendingUser = message;
      continue;
    }

    if (message.role === "assistant") {
      if (pendingUser) {
        completedTurns.push([pendingUser, message]);
        pendingUser = null;
      } else if (completedTurns.length > 0) {
        // Preserve additional assistant/tool-continuation messages belonging
        // to the most recently completed user turn.
        completedTurns[completedTurns.length - 1].push(message);
      }
    }
  }

  const selected: UIMessage[] = [];
  let totalChars = 0;

  // Keep only the latest unmatched user message as the active request.
  if (pendingUser) {
    selected.unshift(pendingUser);
    totalChars = serializedSize(pendingUser) ?? 0;
  }

  // Walk backward over at most the latest eight completed turns. Never
  // retain a tool/final assistant message after dropping its user message.
  const recentCompletedTurns = completedTurns.slice(-MAX_COMPLETED_TURNS);
  let messageCount = selected.length;
  for (let index = recentCompletedTurns.length - 1; index >= 0; index--) {
    const turn = recentCompletedTurns[index];
    if (messageCount + turn.length > MAX_MODEL_MESSAGES) break;

    const sizes = turn.map(serializedSize);
    if (sizes.some((size) => size === null)) continue;
    const turnChars = (sizes as number[]).reduce((sum, size) => sum + size, 0);

    if (selected.length > 0 && totalChars + turnChars > MAX_CONTEXT_CHARS) break;

    selected.unshift(...turn);
    totalChars += turnChars;
    messageCount += turn.length;
  }

  // The current pending request is always preserved, even if it alone exceeds
  // the context budget.
  return selected;
}
