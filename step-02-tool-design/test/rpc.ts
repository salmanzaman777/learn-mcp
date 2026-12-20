import { exports } from "cloudflare:workers";
import { expect } from "vite-plus/test";
import { z } from "zod";

// Parsing the reply gives the tests a typed result instead of `any`.
const Reply = z.object({
	id: z.number(),
	result: z.object({
		isError: z.boolean().optional(),
		structuredContent: z.record(z.string(), z.unknown()).default({}),
		content: z.array(z.object({ type: z.string(), text: z.string() })),
	}),
});

// Calls a tool through the real Worker fetch handler, as a client would over HTTP.
export async function callTool(name: string, args: object, id = 1): Promise<z.infer<typeof Reply>> {
	const response = await exports.default.fetch("https://example.com/mcp", {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Accept: "application/json, text/event-stream",
		},
		body: JSON.stringify({
			jsonrpc: "2.0",
			id,
			method: "tools/call",
			params: { name, arguments: args },
		}),
	});
	expect(response.status).toBe(200);
	// The handler may answer as plain JSON or as one server-sent event; accept both.
	const text = await response.text();
	const json = text.startsWith("{")
		? text
		: (text.split("\n").find((line) => line.startsWith("data: ")) ?? "").slice(6);
	return Reply.parse(JSON.parse(json));
}
