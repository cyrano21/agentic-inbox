const DAY = 24 * 60 * 60 * 1000;
const PREVIEW_LIMIT = 50;
const APP_URL = "https://agentic-inbox.louiscyrano.workers.dev";

type DigestEmail = { subject: string | null; sender: string | null };
type Snapshot = { total: number; oldUnread: number; preview: DigestEmail[] };
type Query = <Row extends Record<string, string | number | null>>(
	sql: string,
	...params: (string | number)[]
) => Row[];

const inbox = "folder_id = (SELECT id FROM folders WHERE name = ?1 OR id = ?1 LIMIT 1)";

export function readDigestSnapshot(query: Query, folder: string, since: string, until: string): Snapshot {
	const window = `${inbox} AND date >= ?2 AND date < ?3`;
	const total = query<{ n: number }>(`SELECT COUNT(*) AS n FROM emails WHERE ${window}`, folder, since, until)[0].n;
	if (!total) return { total, oldUnread: 0, preview: [] };
	return {
		total,
		oldUnread: query<{ n: number }>(
			`SELECT COUNT(*) AS n FROM emails WHERE ${inbox} AND (read = 0 OR read IS NULL) AND (date < ?2 OR date IS NULL OR date = '')`,
			folder, since,
		)[0].n,
		preview: query<DigestEmail>(
			`SELECT subject, sender FROM emails WHERE ${window} ORDER BY date DESC, id DESC LIMIT ?4`,
			folder, since, until, PREVIEW_LIMIT,
		),
	};
}

interface DigestIO {
	loadCursor(): Promise<number | undefined>;
	saveCursor(value: number): Promise<void>;
	read(since: string, until: string): Snapshot;
	send(mail: { subject: string; text: string }): Promise<void>;
}

const singleLine = (value: string | null, fallback: string) =>
	value?.replace(/[\r\n\t]+/g, " ").trim().slice(0, 300) || fallback;

export async function runDailyDigest(io: DigestIO, mailbox: string, cutoff: number) {
	let cursor = await io.loadCursor();
	if (cursor !== undefined && cutoff <= cursor) return "already-processed";
	if (cursor === undefined) {
		// Persist the starting boundary so a failed first send can be retried tomorrow.
		cursor = cutoff - DAY;
		await io.saveCursor(cursor);
	}
	const snapshot = io.read(
		new Date(cursor).toISOString(),
		new Date(cutoff).toISOString(),
	);
	if (snapshot.total) {
		const lines = snapshot.preview.map((email, i) =>
			`${i + 1}. ${singleLine(email.subject, "(sans objet)")} — de ${singleLine(email.sender, "?")}`,
		);
		const remaining = snapshot.total - snapshot.preview.length;
		await io.send({
			subject: `☀️ Résumé quotidien — ${snapshot.total} nouveau(x) e-mail(s)`,
			text: [
				`Boîte : ${mailbox}`,
				`Nouveaux e-mails (${snapshot.total})\n${lines.join("\n")}` +
					(remaining ? `\n+ ${remaining} à consulter dans la boîte.` : ""),
				`Anciens non lus : ${snapshot.oldUnread} (liste dans la boîte).`,
				`→ Ouvrez l’app : ${APP_URL}`,
			].join("\n\n"),
		});
	}
	// Never lose a window on a failed send. Empty windows are complete too.
	await io.saveCursor(cutoff);
	return snapshot.total ? "sent" : "no-new-mail";
}
