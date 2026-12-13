// Copyright (c) 2026 Cloudflare, Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { eq } from "drizzle-orm";
import { Folders } from "../../shared/folders";
import { sendEmail, SmtpDeliveryError } from "../email-sender";
import { ensureNeonSchema, getNeonDb } from "../db/neon-client";
import { appSettings } from "../db/neon-schema";
import { MailboxRepository } from "../db/repositories/mailbox-repository";
import type { Env } from "../types";
import { createEmailBriefing } from "./email-intelligence";

export interface NotificationEmailRecord {
  id?: string;
  message_id?: string | null;
  thread_id?: string | null;
  in_reply_to?: string | null;
  email_references?: string | null;
  subject?: string;
  sender?: string;
  date?: string | Date;
  body?: string;
  read?: boolean;
}

export interface IncomingNotificationInput {
  mailboxId: string;
  eventId: string;
  sender: string;
  subject: string;
  body: string;
  date: string;
  threadId: string;
  isReplyToSentEmail: boolean;
}

interface NotificationSettings {
  recipientEmail?: string;
  notifyOnNewEmail?: boolean;
  notifyOnSentThreadReply?: boolean;
  dailyDigestEnabled?: boolean;
  dailyDigestTime?: string;
  timezone?: string;
  followUpRemindersEnabled?: boolean;
  followUpAfterDays?: number;
  aiBriefingsEnabled?: boolean;
}

interface PendingNotification {
  id: string;
  recipient: string;
  subject: string;
  text: string;
  queuedAt: string;
  kind: "new-email" | "sent-thread-reply" | "digest";
}

interface NotificationState {
  pending?: PendingNotification[];
  sentIds?: string[];
  lastDigestDate?: string;
  lastDigestAt?: string;
  remindedSentIds?: string[];
}

const STATE_PREFIX = "email-notifications:";
const DEFAULT_TIMEZONE = "Asia/Kolkata";
const DEFAULT_DIGEST_TIME = "09:00";
const MAX_PENDING = 100;
const MAX_SENT_IDS = 500;
const MAX_REMINDER_IDS = 500;

function cleanText(value: string): string {
  return value
    .replace(/<\s*(script|style)[^>]*>[\s\S]*?<\/\s*\1\s*>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function stateKey(mailboxId: string): string {
  return STATE_PREFIX + mailboxId.toLowerCase();
}

async function readState(db: ReturnType<typeof getNeonDb>, mailboxId: string): Promise<NotificationState> {
  const rows = await db
    .select({ valueJson: appSettings.valueJson })
    .from(appSettings)
    .where(eq(appSettings.key, stateKey(mailboxId)))
    .limit(1);
  const value = rows[0]?.valueJson;
  return value && typeof value === "object" ? value as NotificationState : {};
}

async function writeState(
  db: ReturnType<typeof getNeonDb>,
  mailboxId: string,
  state: NotificationState,
): Promise<void> {
  const key = stateKey(mailboxId);
  const updatedAt = new Date();
  await db.insert(appSettings)
    .values({ key, valueJson: state, updatedAt })
    .onConflictDoUpdate({
      target: appSettings.key,
      set: { valueJson: state, updatedAt },
    });
}

function getRecipient(settings: NotificationSettings, env: Env): string | null {
  const recipient = (settings.recipientEmail || env.CLERK_ALLOWED_EMAIL || "").trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient) ? recipient : null;
}

function getNotificationSettings(settings: Record<string, unknown>): NotificationSettings {
  const value = settings.notifications;
  return value && typeof value === "object" ? value as NotificationSettings : {};
}

function getFrom(env: Env): string {
  return env.ZOHO_SMTP_USERNAME;
}

function digestDateParts(now: Date, timezone: string): { date: string; time: string } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return {
    date: `${values.year}-${values.month}-${values.day}`,
    time: `${values.hour}:${values.minute}`,
  };
}

export function isDigestScheduleDue(now: Date, timezone: string, digestTime: string): boolean {
  try {
    const localTime = digestDateParts(now, timezone).time;
    const [hour, minute] = localTime.split(":").map(Number);
    const [targetHour, targetMinute] = digestTime.split(":").map(Number);
    if (![hour, minute, targetHour, targetMinute].every(Number.isInteger)) return false;
    const currentMinute = hour * 60 + minute;
    const target = targetHour * 60 + targetMinute;
    // Cron runs every 15 minutes. Accept the following quarter-hour window
    // so small scheduler delays do not cause a digest to be skipped.
    return (currentMinute - target + 1440) % 1440 < 15;
  } catch {
    return isDigestScheduleDue(now, DEFAULT_TIMEZONE, digestTime);
  }
}

function parseReferences(value?: string | null): string[] {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    if (Array.isArray(parsed)) return parsed.filter((item): item is string => typeof item === "string");
  } catch {
    // Older messages may contain an unparsed References header.
  }
  return value.split(/[\s,]+/).map((item) => item.replace(/[<>]/g, "")).filter(Boolean);
}

function referencedMessageIds(email: NotificationEmailRecord): Set<string> {
  return new Set([
    email.in_reply_to || "",
    ...parseReferences(email.email_references),
  ].filter(Boolean));
}

export function isReplyToSentMessage(
  threadId: string,
  inReplyTo: string | null,
  references: string[],
  sentMessages: NotificationEmailRecord[],
): boolean {
  const refs = new Set([inReplyTo || "", ...references].filter(Boolean));
  return sentMessages.some((sent) =>
    Boolean((sent.thread_id && sent.thread_id === threadId) ||
      (sent.message_id && refs.has(sent.message_id)) ||
      (sent.id && refs.has(sent.id))),
  );
}

export function findUnansweredSentMessages(
  sentMessages: NotificationEmailRecord[],
  inboxMessages: NotificationEmailRecord[],
  now: Date,
  afterDays: number,
  alreadyReminded: string[],
): NotificationEmailRecord[] {
  const repliedTo = new Set<string>();
  for (const email of inboxMessages) {
    if (email.thread_id) repliedTo.add(email.thread_id);
    for (const ref of referencedMessageIds(email)) repliedTo.add(ref);
  }
  const threshold = Math.max(1, Math.min(30, afterDays)) * 24 * 60 * 60 * 1000;
  const reminded = new Set(alreadyReminded);
  return sentMessages.filter((email) => {
    if (!email.id || reminded.has(email.id)) return false;
    const sentAt = email.date ? (email.date instanceof Date ? email.date.getTime() : new Date(email.date).getTime()) : Number.NaN;
    if (!Number.isFinite(sentAt) || now.getTime() - sentAt < threshold) return false;
    if (email.thread_id && repliedTo.has(email.thread_id)) return false;
    if (email.message_id && repliedTo.has(email.message_id)) return false;
    return true;
  });
}

function formatEmailList(emails: NotificationEmailRecord[], max = 25): string {
  return emails.slice(0, max).map((email, index) => {
    const when = email.date ? (email.date instanceof Date ? email.date : new Date(email.date)).toLocaleString("en-IN", { timeZone: DEFAULT_TIMEZONE }) : "Time unavailable";
    const sender = email.sender || "Unknown sender";
    const subject = email.subject?.trim() || "(no subject)";
    return `${index + 1}. ${subject}\n   From: ${sender}\n   Received/sent: ${when}`;
  }).join("\n\n");
}

async function sendQueuedEmail(env: Env, item: PendingNotification): Promise<"sent" | "unknown" | "failed"> {
  try {
    await sendEmail(env, {
      to: item.recipient,
      from: getFrom(env),
      subject: item.subject,
      text: item.text,
    });
    return "sent";
  } catch (error) {
    if (error instanceof SmtpDeliveryError && error.outcome === "unknown") {
      console.error("Notification SMTP result is ambiguous; suppressing retry to avoid duplicate delivery", {
        notificationId: item.id,
        message: error.message,
      });
      return "unknown";
    }
    console.error("Email notification delivery failed; it remains queued for retry", {
      notificationId: item.id,
      message: error instanceof Error ? error.message : String(error),
    });
    return "failed";
  }
}

async function enqueueNotification(
  env: Env,
  mailboxId: string,
  item: PendingNotification,
): Promise<void> {
  const db = getNeonDb(env);
  const state = await readState(db, mailboxId);
  const pending = state.pending || [];
  const sentIds = state.sentIds || [];
  if (pending.some((queued) => queued.id === item.id) || sentIds.includes(item.id)) return;
  state.pending = [...pending, item].slice(-MAX_PENDING);
  await writeState(db, mailboxId, state);
  await dispatchPendingNotifications(env, mailboxId);
}

async function dispatchPendingNotifications(env: Env, mailboxId: string): Promise<void> {
  const db = getNeonDb(env);
  const state = await readState(db, mailboxId);
  const pending = state.pending || [];
  if (pending.length === 0) return;

  const stillPending: PendingNotification[] = [];
  const sentIds = [...(state.sentIds || [])];
  for (const item of pending) {
    const outcome = await sendQueuedEmail(env, item);
    if (outcome === "failed") {
      stillPending.push(item);
      continue;
    }
    sentIds.push(item.id);
  }

  await writeState(db, mailboxId, {
    ...state,
    pending: stillPending,
    sentIds: sentIds.slice(-MAX_SENT_IDS),
  });
}

export async function notifyIncomingEmail(env: Env, input: IncomingNotificationInput): Promise<void> {
  await ensureNeonSchema(env);
  const repo = new MailboxRepository(getNeonDb(env));
  const mailbox = await repo.getMailbox(input.mailboxId);
  if (!mailbox) return;

  const settings = getNotificationSettings(mailbox.settings);
  const enabled = input.isReplyToSentEmail
    ? settings.notifyOnSentThreadReply !== false
    : settings.notifyOnNewEmail !== false;
  const recipient = getRecipient(settings, env);
  if (!enabled || !recipient) return;

  const kind = input.isReplyToSentEmail ? "sent-thread-reply" : "new-email";
  const label = input.isReplyToSentEmail ? "Reply to an email you sent" : "New email received";
  const preview = cleanText(input.body).slice(0, 500);
  const briefing = settings.aiBriefingsEnabled === false ? null : await createEmailBriefing(env, {
    sender: input.sender, subject: input.subject, body: cleanText(input.body).slice(0, 8000),
  });
  const priorityPrefix = briefing?.priority === "urgent" ? "[URGENT] " : briefing?.priority === "important" ? "[IMPORTANT] " : "";
  const item: PendingNotification = {
    id: `${kind}:${input.eventId}`,
    recipient,
    subject: `[Agentic Inbox] ${priorityPrefix}${label}: ${input.subject || "(no subject)"}`.slice(0, 240),
    text: [
      label,
      `Mailbox: ${input.mailboxId}`,
      `From: ${input.sender || "Unknown sender"}`,
      `Subject: ${input.subject || "(no subject)"}`,
      `Date: ${input.date}`,
      input.threadId ? `Thread: ${input.threadId}` : "",
      briefing ? `Priority: ${briefing.priority.toUpperCase()}` : "",
      briefing ? `AI summary: ${briefing.summary}` : "",
      briefing ? `Suggested action: ${briefing.action}` : "",
      briefing ? `Deadline: ${briefing.deadline}` : "",
      "",
      preview ? `Preview: ${preview}` : "No text preview available.",
      "",
      "Open Agentic Inbox to read and manage the full conversation.",
    ].filter(Boolean).join("\n"),
    queuedAt: new Date().toISOString(),
    kind,
  };
  await enqueueNotification(env, input.mailboxId, item);
}

function asEmailRecords(value: unknown): NotificationEmailRecord[] {
  return Array.isArray(value) ? value as NotificationEmailRecord[] : [];
}

async function processMailboxSchedule(env: Env, mailbox: { id: string; email: string; settings: Record<string, unknown> }, now: Date): Promise<void> {
  const settings = getNotificationSettings(mailbox.settings);
  const recipient = getRecipient(settings, env);
  await dispatchPendingNotifications(env, mailbox.id);
  if (!recipient || (!settings.dailyDigestEnabled && !settings.followUpRemindersEnabled)) return;

  let timezone = settings.timezone || DEFAULT_TIMEZONE;
  try { new Intl.DateTimeFormat("en-US", { timeZone: timezone }); }
  catch { timezone = DEFAULT_TIMEZONE; }
  const digestTime = settings.dailyDigestTime || DEFAULT_DIGEST_TIME;
  if (!isDigestScheduleDue(now, timezone, digestTime)) return;

  await ensureNeonSchema(env);
  const db = getNeonDb(env);
  const state = await readState(db, mailbox.id);
  const localDate = digestDateParts(now, timezone).date;
  if (state.lastDigestDate === localDate) return;

  const stub = env.MAILBOX.get(env.MAILBOX.idFromName(mailbox.id));
  const inbox = asEmailRecords(await stub.getEmails({
    folder: Folders.INBOX, page: 1, limit: 100, sortColumn: "date", sortDirection: "DESC",
  }));
  const sent = settings.followUpRemindersEnabled
    ? asEmailRecords(await stub.getEmails({
      folder: Folders.SENT, page: 1, limit: 100, sortColumn: "date", sortDirection: "DESC",
    }))
    : [];

  const previousDigestAt = state.lastDigestAt
    ? new Date(state.lastDigestAt).getTime()
    : now.getTime() - 24 * 60 * 60 * 1000;
  const newEmails = settings.dailyDigestEnabled
    ? inbox.filter((email) => email.date && new Date(email.date).getTime() > previousDigestAt)
    : [];
  const followUps = settings.followUpRemindersEnabled
    ? findUnansweredSentMessages(sent, inbox, now, settings.followUpAfterDays || 3, state.remindedSentIds || [])
    : [];

  const sections: string[] = [];
  if (settings.dailyDigestEnabled) {
    sections.push(`Inbox activity: ${newEmails.length} new email(s) since the previous digest.`);
    if (newEmails.length) sections.push(formatEmailList(newEmails));
  }
  if (followUps.length) {
    sections.push(`Follow-up needed: ${followUps.length} sent email(s) have not received a reply after ${settings.followUpAfterDays || 3} day(s).`);
    sections.push(formatEmailList(followUps));
  }

  const hasContent = newEmails.length > 0 || followUps.length > 0;
  if (hasContent) {
    const subject = followUps.length && newEmails.length
      ? `[Agentic Inbox] Daily digest: ${newEmails.length} new · ${followUps.length} follow-ups`
      : followUps.length
        ? `[Agentic Inbox] ${followUps.length} email follow-up reminder(s)`
        : `[Agentic Inbox] Daily digest: ${newEmails.length} new email(s)`;
    const item: PendingNotification = {
      id: `digest:${mailbox.id}:${localDate}`,
      recipient,
      subject,
      text: [
        `Agentic Inbox summary for ${localDate} (${timezone})`,
        "",
        ...sections,
        "",
        "This is your scheduled mailbox summary.",
      ].join("\n\n"),
      queuedAt: now.toISOString(),
      kind: "digest",
    };
    await enqueueNotification(env, mailbox.id, item);
  }

  // Read after enqueue/send so delivery bookkeeping is not overwritten.
  // If enqueueing fails, the date remains unmarked and the next cron tick retries.
  const latestState = await readState(db, mailbox.id);
  await writeState(db, mailbox.id, {
    ...latestState,
    lastDigestDate: localDate,
    lastDigestAt: now.toISOString(),
    remindedSentIds: [...(state.remindedSentIds || []), ...followUps.map((email) => email.id!).filter(Boolean)].slice(-MAX_REMINDER_IDS),
  });
}

export async function runScheduledEmailNotifications(env: Env, now = new Date()): Promise<void> {
  await ensureNeonSchema(env);
  const repo = new MailboxRepository(getNeonDb(env));
  const mailboxes = await repo.listMailboxes();
  for (const mailbox of mailboxes) {
    try {
      await processMailboxSchedule(env, mailbox, now);
    } catch (error) {
      console.error("Scheduled email notifications failed for mailbox", mailbox.id, error);
    }
  }
}
