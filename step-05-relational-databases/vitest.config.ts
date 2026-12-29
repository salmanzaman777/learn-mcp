import { createServer } from "node:net";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vite-plus";

// Asks the system for a port nobody is using, so two test runs can go side by side.
function freePort(): Promise<number> {
	return new Promise((resolve, reject) => {
		const server = createServer();
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const address = server.address();
			server.close(() => resolve(typeof address === "object" && address ? address.port : 0));
		});
	});
}

export default defineConfig(async () => {
	// test/postgres.ts starts the database on this port, in the same process.
	const port = (process.env.TEST_PG_PORT ??= String(await freePort()));
	return {
		plugins: [
			cloudflareTest({
				config: true,
				miniflare: {
					bindings: {
						// Dummy values: tests never reach GitHub or use a real secret.
						BETTER_AUTH_SECRET: "test-only-secret-that-is-long-enough-1234",
						GITHUB_CLIENT_ID: "test-github-client-id",
						GITHUB_CLIENT_SECRET: "test-github-client-secret",
						// The run's own throwaway Postgres, never Neon.
						DATABASE_URL: `postgres://postgres:test@127.0.0.1:${port}/postgres`,
						TEST_MIGRATIONS: await readD1Migrations("./migrations"),
					},
				},
			}),
		],
		test: {
			globalSetup: ["./test/postgres.ts"],
			setupFiles: ["./test/setup.ts"],
			// The first test or beforeAll in a file also waits for the Worker to start and a whole sign-in, which can
			// pass the default limits (5 and 10 seconds) on a busy computer.
			testTimeout: 20_000,
			hookTimeout: 30_000,
		},
	};
});
