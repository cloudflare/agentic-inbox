import { describe, expect, it } from "vitest";
import type { UIMessage } from "ai";
import { buildChatModelContext } from "../workers/lib/llm/chat-context";

function message(id: string, role: "user" | "assistant", text: string): UIMessage {
  return {
    id,
    role,
    parts: [{ type: "text", text }],
  } as UIMessage;
}

describe("buildChatModelContext", () => {
  it("drops unanswered stale user messages and keeps only the newest request", () => {
    const history = [
      message("old-task", "user", "Draft a response to the latest email"),
      message("hi-1", "user", "hi"),
      message("hi-2", "user", "hello"),
      message("latest", "user", "Show me the latest inbox emails"),
    ];

    expect(buildChatModelContext(history).map((item) => item.id)).toEqual(["latest"]);
  });

  it("preserves completed user/assistant turns and keeps a trailing current user message", () => {
    const history: UIMessage[] = [];
    for (let i = 0; i < 10; i++) {
      history.push(message(`user-${i}`, "user", `question ${i}`));
      history.push(message(`assistant-${i}`, "assistant", `answer ${i}`));
    }
    history.push(message("current", "user", "new question"));

    const result = buildChatModelContext(history);
    expect(result.map((item) => item.id)).toEqual([
      ...Array.from({ length: 8 }, (_, i) => i + 2).flatMap((i) => [
        `user-${i}`,
        `assistant-${i}`,
      ]),
      "current",
    ]);
  });

  it("keeps assistant continuation/tool messages attached to their completed turn", () => {
    const history = [
      message("user-1", "user", "Find my newest email"),
      message("assistant-tool", "assistant", "tool call"),
      message("assistant-final", "assistant", "Here is the newest email"),
      message("user-2", "user", "Thanks"),
    ];

    expect(buildChatModelContext(history).map((item) => item.id)).toEqual([
      "user-1",
      "assistant-tool",
      "assistant-final",
      "user-2",
    ]);
  });

  it("bounds old context while always preserving the newest message", () => {
    const history = [
      message("old", "user", "x".repeat(45_000)),
      message("old-answer", "assistant", "old answer"),
      message("latest", "user", "latest question"),
    ];

    expect(buildChatModelContext(history).map((item) => item.id)).toEqual(["latest"]);
  });

  it("does not mutate the durable transcript supplied by the caller", () => {
    const history = [
      message("old", "user", "old question"),
      message("latest", "user", "latest question"),
    ];
    const before = structuredClone(history);

    buildChatModelContext(history);

    expect(history).toEqual(before);
  });
});
