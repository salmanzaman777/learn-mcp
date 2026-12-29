import { Client } from "pg";

// The only file that opens a connection to the business database.
// Each call gets its own connection, because a Worker's connections belong to the request that
// opened them and can't be shared with later ones.
export async function withDb<T>(url: string, fn: (db: Client) => Promise<T>): Promise<T> {
	// Neon pauses an idle database, and waking it can take a few seconds.
	const db = new Client({ connectionString: url, connectionTimeoutMillis: 10_000 });
	let closing = false;
	// If the connection drops, pg emits an "error" event, and an event nobody listens for crashes
	// the request. Log the code and message only: the client object holds the password.
	db.on("error", (error: Error & { code?: string }) => {
		// The Workers socket also reports our own close as an error, on every normal call.
		if (closing) return;
		console.error("Database connection failed", error.code ?? "", error.message);
	});
	try {
		await db.connect();
		// Every tool in this step only reads. This stops an accidental write, but it is not a
		// security boundary: step 6 adds a role that has fewer rights.
		await db.query("BEGIN READ ONLY");
		await db.query("SET LOCAL statement_timeout = '5s'");
		const result = await fn(db);
		await db.query("COMMIT");
		return result;
	} finally {
		closing = true;
		// Closing also rolls back a transaction that didn't commit. A failure to close must not
		// hide the query's own error.
		await db.end().catch(() => {});
	}
}
