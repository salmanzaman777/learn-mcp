import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import EmbeddedPostgres from "embedded-postgres";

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
		onLog: () => {},
	});
	await postgres.initialise();
	await postgres.start();
	return () => postgres.stop();
}
