// A deliberately BAD version of create_note, kept only to compare against the good one
// in src/index.ts (see tool-design-comparison.md). It is NOT registered on the server:
// test/annotations.test.ts fails if any tool beyond the four notes tools is listed.
//
// To try it in Claude yourself, call registerBadTool(server) in createServer(), deploy,
// test, then remove the call again. It writes under "bad:" keys, so it can never
// corrupt the real notes.
import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";

export function registerBadTool(server: McpServer): void {
	server.registerTool(
		// Vague name: "save" what? A file, a setting, a draft order, a note?
		"save",
		{
			// No title, no description, no annotations, no output schema.
			// Loose schema: one free-text blob and an optional untyped "type".
			inputSchema: z.object({
				data: z.string(),
				type: z.string().optional(),
			}),
		},
		async ({ data, type }) => {
			await env.NOTES.put(`bad:${crypto.randomUUID()}`, JSON.stringify({ data, type }));
			// Bare success: no ID, so the model can't read or delete what it just made.
			return { content: [{ type: "text", text: "ok" }] };
		},
	);
}
