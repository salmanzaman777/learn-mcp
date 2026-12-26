import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vite-plus";

export default defineConfig(async () => ({
	plugins: [
		cloudflareTest({
			config: true,
			miniflare: {
				bindings: {
					// Dummy values: tests never reach GitHub or use a real secret.
					BETTER_AUTH_SECRET: "test-only-secret-that-is-long-enough-1234",
					GITHUB_CLIENT_ID: "test-github-client-id",
					GITHUB_CLIENT_SECRET: "test-github-client-secret",
					TEST_MIGRATIONS: await readD1Migrations("./migrations"),
				},
			},
		}),
	],
	test: { setupFiles: ["./test/setup.ts"] },
}));
