import { exports } from "cloudflare:workers";
import { expect } from "vite-plus/test";
import { z } from "zod";
import { connect, RESOURCE } from "./oauth.ts";

// Parsing the reply gives the tests a typed result instead of `any`.
const Reply = z.object({
	id: z.number(),
	result: z.object({
		isError: z.boolean().optional(),
		structuredContent: z.record(z.string(), z.unknown()).default({}),
		content: z.array(z.object({ type: z.string(), text: z.string() })),
	}),
});

const ToolList = z.object({
	result: z.object({
		tools: z.array(
			z.object({
				name: z.string(),
				outputSchema: z.object({}).loose().optional(),
				annotations: z.record(z.string(), z.unknown()).default({}),
			}),
		),
	}),
});

// Every call needs a token. Tests about one user leave it out and get this shared one.
let token: Promise<string> | undefined;
const signedIn = () =>
	(token ??= connect({ id: 1000, login: "rep", name: "Rep", email: "rep@example.com" }));

// Sends one JSON-RPC request through the real Worker fetch handler, as a client would over HTTP.
async function post<T>(
	schema: z.ZodType<T>,
	id: number,
	method: string,
	params: object,
	asUser?: string,
): Promise<T> {
	const response = await exports.default.fetch(RESOURCE, {
		method: "POST",
		headers: {
			// Every real request has a Host header; a hand-made one has to add it.
			Host: new URL(RESOURCE).host,
			"Content-Type": "application/json",
			Accept: "application/json, text/event-stream",
			Authorization: `Bearer ${asUser ?? (await signedIn())}`,
		},
		body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
	});
	expect(response.status).toBe(200);
	// The handler may answer as plain JSON or as one server-sent event; accept both.
	const text = await response.text();
	const json = text.startsWith("{")
		? text
		: (text.split("\n").find((line) => line.startsWith("data: ")) ?? "").slice(6);
	return schema.parse(JSON.parse(json));
}

// Any JSON-RPC method, for resources and prompts. The reply holds either a result or an error.
const AnyReply = z.object({
	result: z.record(z.string(), z.unknown()).optional(),
	error: z.object({ code: z.number(), message: z.string() }).optional(),
});

export async function rpc(
	method: string,
	params: object,
	asUser?: string,
): Promise<z.infer<typeof AnyReply>> {
	return post(AnyReply, 1, method, params, asUser);
}

export async function callTool(
	name: string,
	args: object,
	id = 1,
	asUser?: string,
): Promise<z.infer<typeof Reply>> {
	return post(Reply, id, "tools/call", { name, arguments: args }, asUser);
}

export async function listTools(): Promise<z.infer<typeof ToolList>["result"]["tools"]> {
	return (await post(ToolList, 1, "tools/list", {})).result.tools;
}
