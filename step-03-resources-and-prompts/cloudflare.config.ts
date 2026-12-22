import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "learn-mcp-step-03",
		// Today in UTC. No nodejs_compat flag: Node.js APIs are on by default from 2026-08-04.
		compatibilityDate: "2026-12-22",
		entrypoint,
		env: {
			// Notes live in KV, not in memory. Step 3's own namespace, created with
			// `cf kv namespaces create --title learn-mcp-step-03-notes`.
			// Local dev and tests use a simulated namespace, not this one.
			NOTES: bindings.kv({ id: "c3b3d7cc96d24a74aa8be8b6b1c6d6a5" }),
		},
		observability: {
			enabled: true,
			logs: { enabled: true },
			traces: { enabled: false },
			issues: { enabled: true },
		},
	},
});
