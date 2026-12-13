import { describe, expect, it, vi } from "vitest";

vi.mock("../workers/email-sender", () => ({
  sendEmail: vi.fn(),
  SmtpDeliveryError: class SmtpDeliveryError extends Error {},
}));
import {
  findUnansweredSentMessages,
  isDigestScheduleDue,
  isReplyToSentMessage,
} from "../workers/lib/email-notifications";

describe("email notification scheduling", () => {
  it("recognizes replies to sent messages from RFC Message-ID references", () => {
    const isReply = isReplyToSentMessage(
      "incoming-thread-id",
      "outbound-message-id",
      ["root-message-id"],
      [{
        id: "stored-sent-id",
        message_id: "outbound-message-id",
        thread_id: "local-sent-thread-id",
      }],
    );

    expect(isReply).toBe(true);
  });

  it("does not classify an unrelated inbound message as a sent-thread reply", () => {
    expect(isReplyToSentMessage("thread-a", null, [], [
      { id: "sent-1", message_id: "message-1", thread_id: "thread-b" },
    ])).toBe(false);
  });

  it("finds only old unanswered sent emails and suppresses already reminded messages", () => {
    const now = new Date("2026-12-01T10:00:00.000Z");
    const sent = [
      { id: "needs-follow-up", message_id: "out-1", thread_id: "thread-1", date: "2026-11-25T10:00:00.000Z" },
      { id: "already-replied", message_id: "out-2", thread_id: "thread-2", date: "2026-11-20T10:00:00.000Z" },
      { id: "already-reminded", message_id: "out-3", thread_id: "thread-3", date: "2026-11-20T10:00:00.000Z" },
      { id: "too-recent", message_id: "out-4", thread_id: "thread-4", date: "2026-11-30T10:00:00.000Z" },
    ];
    const inbox = [
      { id: "reply", message_id: "in-2", in_reply_to: "out-2", thread_id: "reply-thread" },
    ];

    const result = findUnansweredSentMessages(sent, inbox, now, 3, ["already-reminded"]);

    expect(result.map((email) => email.id)).toEqual(["needs-follow-up"]);
  });

  it("checks digest times using the configured local timezone", () => {
    expect(isDigestScheduleDue(new Date("2026-12-01T03:30:00.000Z"), "Asia/Kolkata", "09:00")).toBe(true);
    expect(isDigestScheduleDue(new Date("2026-12-01T03:44:00.000Z"), "Asia/Kolkata", "09:00")).toBe(true);
    expect(isDigestScheduleDue(new Date("2026-12-01T03:45:00.000Z"), "Asia/Kolkata", "09:00")).toBe(false);
  });
});
