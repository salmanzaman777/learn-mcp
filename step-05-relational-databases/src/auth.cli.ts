// Used only to generate migrations, never by the Worker:
// `npx auth@1.7.32 generate --config src/auth.cli.ts --yes --output migrations/0001_auth.sql`.
// The CLI runs in Node and can't reach D1, so it gets an empty in-memory SQLite database.
// Everything else comes from createAuth, so the tables always match the plugins the Worker uses.
import { DatabaseSync } from "node:sqlite";
import { createAuth } from "./auth.ts";

export const auth = createAuth({
	AUTH_DB: new DatabaseSync(":memory:") as unknown as D1Database,
	BETTER_AUTH_URL: "https://example.com",
	BETTER_AUTH_SECRET: "only-for-generating-the-schema-not-a-secret",
	GITHUB_CLIENT_ID: "unused",
	GITHUB_CLIENT_SECRET: "unused",
});
