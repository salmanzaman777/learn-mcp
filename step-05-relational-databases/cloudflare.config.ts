import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "learn-mcp-step-05",
		// Today in UTC. No nodejs_compat flag: Node.js APIs are on by default from 2026-08-04.
		compatibilityDate: "2026-12-29",
		entrypoint,
		env: {
			// The notes tools copied from step 4, until sales data in Neon replaces them. No id on purpose:
			// step 4 keeps its own namespace, so do not deploy this step while the binding is here.
			// Local dev and tests use a simulated namespace, not this one.
			NOTES: bindings.kv(),
			// Sign-in data only: users, sessions, companies and connected apps. Created with
			// `cf d1 create --name learn-mcp-step-05-auth`. Local dev and tests use a simulated one.
			AUTH_DB: bindings.d1({
				name: "learn-mcp-step-05-auth",
				id: "679a02e3-e63f-4912-9a98-7f7b14ccc3f6",
			}),
			// This server's public address. Tokens are issued by it and only valid for its /mcp,
			// so it must match the deployed URL exactly. Not a secret.
			BETTER_AUTH_URL: bindings.text("https://learn-mcp-step-05.bi-genie.workers.dev"),
			// Values are set with `cf workers secrets update <NAME>`, never written here.
			BETTER_AUTH_SECRET: bindings.secret(),
			GITHUB_CLIENT_ID: bindings.secret(),
			GITHUB_CLIENT_SECRET: bindings.secret(),
			// Neon's pooled connection string. Business data only; sign-in data stays in D1.
			DATABASE_URL: bindings.secret(),
		},
		observability: {
			enabled: true,
			logs: { enabled: true },
			traces: { enabled: false },
			issues: { enabled: true },
		},
	},
});
