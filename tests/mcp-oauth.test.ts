import { describe, expect, it } from "vitest";
import { isAllowedClerkMcpUser } from "../workers/lib/mcp-oauth";

const allowedEmail = "hellocloud.webdev@gmail.com";

function user(overrides: Record<string, unknown> = {}) {
  return {
    id: "user_123",
    primaryEmailAddressId: "email_1",
    emailAddresses: [{
      id: "email_1",
      emailAddress: allowedEmail,
      verification: { status: "verified" },
    }],
    ...overrides,
  };
}

describe("MCP OAuth user authorization", () => {
  it("accepts the verified primary email on the configured allowlist", () => {
    expect(isAllowedClerkMcpUser(user(), allowedEmail)).toBe(true);
  });

  it("compares allowlisted email addresses case-insensitively", () => {
    expect(isAllowedClerkMcpUser(user(), " HelloCloud.WebDev@gmail.com ")).toBe(true);
  });

  it("rejects a different primary email", () => {
    expect(isAllowedClerkMcpUser(user({
      emailAddresses: [{
        id: "email_1",
        emailAddress: "other@example.com",
        verification: { status: "verified" },
      }],
    }), allowedEmail)).toBe(false);
  });

  it("rejects an unverified primary email", () => {
    expect(isAllowedClerkMcpUser(user({
      emailAddresses: [{
        id: "email_1",
        emailAddress: allowedEmail,
        verification: { status: "unverified" },
      }],
    }), allowedEmail)).toBe(false);
  });

  it("does not authorize a secondary allowlisted email when the primary email differs", () => {
    expect(isAllowedClerkMcpUser(user({
      primaryEmailAddressId: "email_1",
      emailAddresses: [
        { id: "email_1", emailAddress: "other@example.com", verification: { status: "verified" } },
        { id: "email_2", emailAddress: allowedEmail, verification: { status: "verified" } },
      ],
    }), allowedEmail)).toBe(false);
  });

  it("rejects users without a primary email", () => {
    expect(isAllowedClerkMcpUser(user({ primaryEmailAddressId: null }), allowedEmail)).toBe(false);
  });
});
