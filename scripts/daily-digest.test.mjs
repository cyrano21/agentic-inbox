import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { readDigestSnapshot, runDailyDigest } from "../workers/lib/daily-digest.ts";

const first = Date.parse("2026-12-21T07:00:00Z");
const day = 86_400_000;

function fixture(t) {
	const db = new DatabaseSync(":memory:");
	t.after(() => db.close());
	db.exec(`CREATE TABLE folders(id TEXT PRIMARY KEY, name TEXT);
		CREATE TABLE emails(id TEXT PRIMARY KEY, folder_id TEXT, date TEXT, read INTEGER, subject TEXT, sender TEXT);
		INSERT INTO folders VALUES ('i', 'Inbox'), ('s', 'Sent');`);
	let cursor;
	const sent = [];
	const io = {
		loadCursor: async () => cursor,
		saveCursor: async (value) => { cursor = value; },
		read: (since, until) => readDigestSnapshot(
			(sql, ...params) => db.prepare(sql).all(Object.fromEntries(params.map((v, i) => [String(i + 1), v]))), "Inbox", since, until,
		),
		send: async (mail) => { sent.push(mail); },
	};
	const add = (id, when, { read = 0, folder = "i", subject = id } = {}) => {
		db.prepare("INSERT INTO emails VALUES (?, ?, ?, ?, ?, 'robot@example.test')")
			.run(id, folder, when === null ? null : new Date(when).toISOString(), read, subject);
	};
	return { io, sent, add, go: (cutoff = first) => runDailyDigest(io, "inbox@example.test", cutoff) };
}

test("new mail including already read; old unread counted but never relisted", async (t) => {
	const f = fixture(t);
	f.add("old", first - day - 1);
	f.add("undated", null, { read: null });
	f.add("already read", first - 50, { read: 1 });
	f.add("not inbox", first - 40, { folder: "s" });
	f.add("next window", first);
	assert.equal(await f.go(), "sent");
	assert.match(f.sent[0].text, /already read/);
	assert.match(f.sent[0].text, /Anciens non lus : 2/);
	assert.doesNotMatch(f.sent[0].text, /old|undated|not inbox|next window/);
	assert.equal(await f.go(), "already-processed");
	assert.equal(await f.go(first + day), "sent");
	assert.match(f.sent[1].text, /next window/);
	assert.doesNotMatch(f.sent[1].text, /already read/);
	assert.equal(await f.go(first + 2 * day), "no-new-mail");
	assert.equal(await f.go(first + day), "already-processed");
	assert.equal(f.sent.length, 2);
});

test("a failed first delivery preserves the first window", async (t) => {
	const f = fixture(t);
	f.add("retry me", first - 1000);
	const send = f.io.send;
	f.io.send = async () => { throw new Error("offline"); };
	await assert.rejects(f.go(), /offline/);
	assert.equal(await f.io.loadCursor(), first - day);
	f.io.send = send;
	assert.equal(await f.go(first + day), "sent");
	assert.match(f.sent[0].text, /retry me/);
	assert.equal(await f.io.loadCursor(), first + day);
});

test("burst counts all 65 emails, lists 50 and reports 15 more", async (t) => {
	const f = fixture(t);
	for (let i = 0; i < 65; i++) f.add(String(i), first - 1);
	assert.equal(await f.go(), "sent");
	assert.match(f.sent[0].subject, /65/);
	assert.equal(f.sent[0].text.match(/robot@example.test/g).length, 50);
	assert.match(f.sent[0].text, /\+ 15 à consulter/);
});
