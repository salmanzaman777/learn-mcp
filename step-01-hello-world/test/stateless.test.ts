import { exports } from "cloudflare:workers";
import { expect, it } from "vite-plus/test";

// Calls greet through the real Worker fetch handler, as a client would over HTTP.
async function callGreet(id: number, name: string): Promise<unknown> {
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
			params: { name: "greet", arguments: { name } },
		}),
	});
	expect(response.status).toBe(200);
	// The handler may answer as plain JSON or as one server-sent event; accept both.
	const text = await response.text();
	const json = text.startsWith("{")
		? text
		: (text.split("\n").find((line) => line.startsWith("data: ")) ?? "").slice(6);
	return JSON.parse(json);
}

it("keeps 20 concurrent greet calls apart", async () => {
	const names = Array.from({ length: 20 }, (_, i) => `User${i}`);

	const replies = await Promise.all(names.map((name, i) => callGreet(i, name)));

	replies.forEach((reply, i) => {
		expect(reply).toMatchObject({
			id: i,
			result: { structuredContent: { greeting: `Hello, ${names[i]}! Welcome to Stockroom.` } },
		});
	});
});
