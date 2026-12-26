import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "learn-mcp-step-04",
		// Today in UTC. No nodejs_compat flag: Node.js APIs are on by default from 2026-08-04.
		compatibilityDate: "2026-12-26",
		entrypoint,
		env: {
			// Notes live in KV, not in memory. Step 4's own namespace, created with
			// `cf kv namespaces create --title learn-mcp-step-04-notes`.
			// Local dev and tests use a simulated namespace, not this one.
			NOTES: bindings.kv({ id: "cf1591f5a8a24833bfac791e8c478bf1" }),
			// Sign-in data only: users, sessions, companies and connected apps. Created with
			// `cf d1 create --name learn-mcp-step-04-auth`. Local dev and tests use a simulated one.
			AUTH_DB: bindings.d1({
				name: "learn-mcp-step-04-auth",
				id: "ba66949f-4c7b-4f27-9707-565be8d2baec",
			}),
			// This server's public address. Tokens are issued by it and only valid for its /mcp,
			// so it must match the deployed URL exactly. Not a secret.
			BETTER_AUTH_URL: bindings.text("https://learn-mcp-step-04.bi-genie.workers.dev"),
			// Values are set with `cf workers secrets update <NAME>`, never written here.
			BETTER_AUTH_SECRET: bindings.secret(),
			GITHUB_CLIENT_ID: bindings.secret(),
			GITHUB_CLIENT_SECRET: bindings.secret(),
		},
		observability: {
			enabled: true,
			logs: { enabled: true },
			traces: { enabled: false },
			issues: { enabled: true },
		},
	},
});
