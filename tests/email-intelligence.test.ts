import { beforeEach, describe, expect, it, vi } from "vitest";

const { generateForRole } = vi.hoisted(() => ({ generateForRole: vi.fn() }));
vi.mock("../workers/lib/llm/run", () => ({ generateForRole }));

import { createEmailBriefing } from "../workers/lib/email-intelligence";

describe("AI email intelligence", () => {
  beforeEach(() => generateForRole.mockReset());

  it("uses AI priority, summary, action and deadline when valid JSON is returned", async () => {
    generateForRole.mockResolvedValue({
      text: JSON.stringify({
        priority: "urgent",
        summary: "The client needs the revised proposal today.",
        action: "Send the revised proposal.",
        deadline: "Today at 5 PM",
      }),
    });

    const result = await createEmailBriefing({} as never, {
      sender: "client@example.com",
      subject: "Proposal required today",
      body: "Please send the revised proposal before 5 PM.",
    });

    expect(result).toEqual({
      priority: "urgent",
      summary: "The client needs the revised proposal today.",
      action: "Send the revised proposal.",
      deadline: "Today at 5 PM",
    });
    expect(generateForRole).toHaveBeenCalledWith(expect.anything(), "scanner", expect.objectContaining({
      temperature: 0.1,
      maxOutputTokens: 180,
    }));
  });

  it("falls back to deterministic classification when the model response is invalid", async () => {
    generateForRole.mockResolvedValue({ text: "provider returned invalid JSON" });

    const result = await createEmailBriefing({} as never, {
      sender: "billing@example.com",
      subject: "URGENT: payment due today",
      body: "Please review the payment.",
    });

    expect(result.priority).toBe("urgent");
    expect(result.summary).toContain("Please review");
    expect(result.action).toContain("Review");
  });

  it("does not trust invalid model priorities or unbounded output", async () => {
    generateForRole.mockResolvedValue({
      text: JSON.stringify({
        priority: "critical",
        summary: "S".repeat(500),
        action: "A".repeat(300),
        deadline: "D".repeat(200),
      }),
    });

    const result = await createEmailBriefing({} as never, {
      sender: "person@example.com",
      subject: "Hello",
      body: "Can we talk?",
    });

    expect(result.priority).toBe("normal");
    expect(result.summary.length).toBeLessThanOrEqual(260);
    expect(result.action.length).toBeLessThanOrEqual(160);
    expect(result.deadline.length).toBeLessThanOrEqual(100);
  });
});
