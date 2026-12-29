import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import EmbeddedPostgres from "embedded-postgres";
import { migrate, readMigrations } from "../scripts/migrate.ts";

// Runs once, in Node, before any test: starts a real Postgres that belongs to this run.
// A mock would accept wrong SQL; this one refuses it, as Neon would.
export default async function setup() {
	const postgres = new EmbeddedPostgres({
		databaseDir: await mkdtemp(join(tmpdir(), "step-05-postgres-")),
		port: Number(process.env.TEST_PG_PORT),
		user: "postgres",
		password: "test",
		// stop() deletes the folder.
		persistent: false,
		// Neon uses UTF-8. Windows would otherwise pick its own encoding.
		initdbFlags: ["--encoding=UTF8", "--locale=C"],
		// No I/O worker processes: on Windows, stop() sometimes left one running, which kept the
		// test run from ending.
		postgresFlags: ["-c", "io_method=sync"],
		onLog: () => {},
	});
	await postgres.initialise();
	await postgres.start();
	// The same runner and files as Neon, so the tests see the same tables and data.
	const db = postgres.getPgClient("postgres", "127.0.0.1");
	try {
		await db.connect();
		await migrate(db, await readMigrations("db/migrations"));
	} catch (error) {
		await postgres.stop();
		throw error;
	} finally {
		await db.end();
	}
	return () => postgres.stop();
}
