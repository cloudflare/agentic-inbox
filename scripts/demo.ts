import assert from "node:assert/strict";
import { z } from "zod";

// Use the local email event handler, never the outbound mail API. Reject
// redirects so a production Access page cannot be mistaken for a local server.
const port = Number(process.argv[2] ?? 5173);
assert(Number.isInteger(port) && port > 0 && port <= 65535, "Supply a local TCP port.");
const origin = `http://127.0.0.1:${port}`;
const mailbox = "me@example.com";
const inbox = `/api/v1/mailboxes/${mailbox}/emails`;
const schedule = "time,topic\r\n10:00,Studio tour\r\n11:00,Printmaking\r\n";
const messages = [
	["news", "Around the studio, December edition", "Meet our four new artists and see their first sketches."],
	["ren", "Photos from the river walk", "I picked out a few favorites for the exhibition. Which one should we print first?"],
	["library", "Your printmaking books are ready", "Your two reservations are ready for pickup at the front desk."],
	["eli", "Revised poster proofs", "The blue ink came out darker than expected. Can you take a look at the proofs on Thursday?"],
	["maya", "Saturday open studio", `<p>Hi there,</p><p>We have twelve visitors joining us this Saturday.
	Can you lead the printmaking session at 11?</p><p>I attached the schedule. Let me know if you need more time to set up.</p><p>Thanks,<br>Maya</p>`],
];

async function request(path: string, init: RequestInit = {}) {
	const response = await fetch(origin + path, { ...init, redirect: "error", signal: AbortSignal.timeout(15000) });
	if (!response.ok) throw new Error(`Local request failed (${response.status}). Check that npm run dev is running on ${origin}.`);
	return response;
}

const config = z.object({ emailAddresses: z.array(z.string()) }).parse(await (await request("/api/v1/config")).json());
assert.deepEqual(config.emailAddresses, [mailbox], "The demo requires the default example mailbox.");
const mailboxes = z.array(z.object({ id: z.string() })).parse(await (await request("/api/v1/mailboxes")).json());
if (!mailboxes.some(item => item.id === mailbox)) {
	await request("/api/v1/mailboxes", {
		method: "POST", headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ name: "me", email: mailbox }),
	});
}

async function list() {
	const data = await (await request(inbox + "?folder=inbox&limit=100")).json();
	return z.object({
		emails: z.array(z.object({ id: z.string(), sender: z.string(), subject: z.string() })),
	}).parse(data).emails;
}

const existing = await list();
for (const [name, subject, body] of messages) {
	const sender = `${name}@example.org`;
	if (existing.some(item => item.sender === sender && item.subject === subject)) continue;
	const raw = [
		`From: ${sender}`, `To: ${mailbox}`, `Subject: ${subject}`, `Message-ID: <demo-${sender}>`,
		"Auto-Submitted: auto-generated", "MIME-Version: 1.0",
		'Content-Type: multipart/mixed; boundary="demo"', "",
		"--demo", "Content-Type: text/html; charset=utf-8", "", body,
		...(name === "maya" ? [
			"--demo", "Content-Type: text/csv", 'Content-Disposition: attachment; filename="schedule.csv"',
			"Content-Transfer-Encoding: base64", "", Buffer.from(schedule).toString("base64"),
		] : []),
		"--demo--", "",
	].join("\r\n");
	const query = new URLSearchParams({ from: sender, to: mailbox });
	await request(`/cdn-cgi/handler/email?${query}`, {
		method: "POST", headers: { "Content-Type": "message/rfc822" }, body: raw,
	});
}

const received = await list();
for (const [name, subject] of messages) {
	assert(received.some(item => item.sender === `${name}@example.org` && item.subject === subject), `Missing sample: ${subject}`);
}
const sample = received.find(item => item.sender === "maya@example.org" && item.subject === "Saturday open studio")!;
const path = `${inbox}/${sample.id}`;
const email = z.object({
	attachments: z.array(z.object({ id: z.string(), filename: z.literal("schedule.csv") })).length(1),
}).parse(await (await request(path)).json());
const csv = await request(`${path}/attachments/${email.attachments[0].id}`);
assert.equal(await csv.text(), schedule);
console.log(`Verified ${messages.length} local messages and the CSV attachment. Open ${origin}/ to view them.`);
