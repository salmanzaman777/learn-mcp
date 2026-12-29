// Applies the numbered SQL files in db/migrations/ to the business database, in order, once each.
// Run it with `npm run db:migrate:dev` or `npm run db:migrate:step-05`.
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "pg";

export type Migration = { name: string; sql: string };

// Any fixed number works, as long as every run asks for the same lock.
const LOCK = 5_050_505;

// Git may give the same file Windows line endings on one computer and not on another,
// so they don't count as a change.
const fingerprint = (sql: string) =>
	createHash("sha256").update(sql.replaceAll("\r\n", "\n")).digest("hex");

// The lock below belongs to one database session. Neon's pooler hands sessions around between
// statements, so migrations need the direct address.
export function refusePooled(url: string): void {
	if (new URL(url).hostname.includes("-pooler")) {
		throw new Error(
			"This is Neon's pooled address. Migrations need the direct one: in Neon, turn connection pooling off and copy the string again.",
		);
	}
}

// Returns the names of the files it applied.
export async function migrate(db: Client, files: Migration[]): Promise<string[]> {
	// Two runs at once would both see the same files as new. The second waits here for the first.
	await db.query("SELECT pg_advisory_lock($1)", [LOCK]);
	try {
		await db.query(
			"CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, sha256 text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())",
		);
		const { rows } = await db.query<{ name: string; sha256: string }>(
			"SELECT name, sha256 FROM schema_migrations ORDER BY name",
		);
		// Check everything that already ran before changing anything.
		for (const { name, sha256 } of rows) {
			const file = files.find((candidate) => candidate.name === name);
			if (!file) throw new Error(`${name} was applied to this database, but the file is missing.`);
			if (fingerprint(file.sql) !== sha256) {
				throw new Error(
					`${name} was edited after it ran. Undo the edit and put the change in a new file.`,
				);
			}
		}

		const done = new Set(rows.map((row) => row.name));
		const applied: string[] = [];
		for (const { name, sql } of files.toSorted((a, b) => (a.name < b.name ? -1 : 1))) {
			if (done.has(name)) continue;
			// The file and its record succeed or fail together.
			await db.query("BEGIN");
			try {
				await db.query(sql);
				await db.query("INSERT INTO schema_migrations (name, sha256) VALUES ($1, $2)", [
					name,
					fingerprint(sql),
				]);
				await db.query("COMMIT");
			} catch (error) {
				await db.query("ROLLBACK");
				throw new Error(`${name} failed, and nothing in it was applied: ${String(error)}`, {
					cause: error,
				});
			}
			applied.push(name);
		}
		return applied;
	} finally {
		await db.query("SELECT pg_advisory_unlock($1)", [LOCK]);
	}
}

export async function readMigrations(dir: string): Promise<Migration[]> {
	const names = (await readdir(dir)).filter((name) => /^\d{4}_\w+\.sql$/.test(name));
	return Promise.all(
		names.map(async (name) => ({ name, sql: await readFile(join(dir, name), "utf8") })),
	);
}

// Opens the database named in the env file. Also used by scripts/seed.ts.
export async function connect(): Promise<Client> {
	const url = process.env.MIGRATE_DATABASE_URL;
	if (!url) throw new Error("Set MIGRATE_DATABASE_URL in the env file (see db/.env.example).");
	refusePooled(url);
	const db = new Client({ connectionString: url, connectionTimeoutMillis: 15_000 });
	db.on("error", (error) => console.error("Database connection failed:", error.message));
	await db.connect();
	const { rows } = await db.query<{ server_version: string }>("SHOW server_version");
	console.log(`Connected to ${db.host}, Postgres ${rows[0]?.server_version}`);
	return db;
}

async function main() {
	const db = await connect();
	try {
		const applied = await migrate(db, await readMigrations("db/migrations"));
		console.log(applied.length ? `Applied: ${applied.join(", ")}` : "Nothing new to apply.");
	} finally {
		await db.end();
	}
}

// Only when run as a command, not when a test imports this file.
if (process.argv[1] === import.meta.filename) {
	main().catch((error: unknown) => {
		// The message only: the full error object can hold connection details.
		console.error(error instanceof Error ? error.message : "Migration failed.");
		process.exitCode = 1;
	});
}
