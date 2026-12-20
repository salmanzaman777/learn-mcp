import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "learn-mcp-step-02",
		// Today in UTC. No nodejs_compat flag: Node.js APIs are on by default from 2026-08-04.
		compatibilityDate: "2026-12-20",
		entrypoint,
		env: {
			// Notes live in KV, not in memory. Step 2's own namespace, created with
			// `cf kv namespaces create --title learn-mcp-step-02-notes`.
			// Local dev and tests use a simulated namespace, not this one.
			NOTES: bindings.kv({ id: "ed31b6df61d04f6b8ab29cdae99400fa" }),
		},
		observability: {
			enabled: true,
			logs: { enabled: true },
			traces: { enabled: false },
			issues: { enabled: true },
		},
	},
});
