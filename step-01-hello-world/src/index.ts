import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

// The factory runs once per request: every request gets a brand-new McpServer,
// so no request's data can leak into another's.
function createServer(): McpServer {
	const server = new McpServer({ name: "learn-mcp-step-01", version: "0.1.0" });

	server.registerTool(
		"greet",
		{
			title: "Greet a person",
			description:
				"Say hello to someone by name. Use this when the user asks you to greet, welcome or say hi to a person.",
			inputSchema: z.object({
				name: z.string().trim().min(1).max(100).describe("The person's name, e.g. Ayesha."),
			}),
			outputSchema: z.object({ greeting: z.string() }),
			annotations: { readOnlyHint: true, openWorldHint: false },
		},
		({ name }) => {
			const greeting = `Hello, ${name}! Welcome to Stockroom.`;
			return { content: [{ type: "text", text: greeting }], structuredContent: { greeting } };
		},
	);

	server.registerTool(
		"get_time",
		{
			title: "Get the current time",
			description:
				"Get the current date and time, optionally in a specific timezone. Use this when the user asks what time or date it is, anywhere in the world. Defaults to UTC.",
			inputSchema: z.object({
				timezone: z
					.string()
					.min(1)
					.max(64)
					.optional()
					.describe("IANA timezone name, e.g. Asia/Karachi or America/New_York. Omit for UTC."),
			}),
			outputSchema: z.object({
				timezone: z.string(),
				local: z.string().describe("Human-readable local date and time."),
				iso: z.string().describe("The same instant in ISO 8601, UTC."),
			}),
			annotations: { readOnlyHint: true, openWorldHint: false },
		},
		({ timezone = "UTC" }) => {
			const now = new Date();
			let local: string;
			try {
				local = new Intl.DateTimeFormat("en-GB", {
					timeZone: timezone,
					dateStyle: "full",
					timeStyle: "long",
				}).format(now);
			} catch {
				// Intl throws a RangeError for unknown zones; return a hint the model can act on.
				return {
					isError: true,
					content: [
						{
							type: "text",
							text: `Unknown timezone "${timezone}". Use an IANA name such as Asia/Karachi, Europe/London or UTC.`,
						},
					],
				};
			}
			const result = { timezone, local, iso: now.toISOString() };
			return {
				content: [{ type: "text", text: `It is ${local} (${timezone}).` }],
				structuredContent: result,
			};
		},
	);

	return server;
}

// Built once per isolate. Safe at module level because it holds no request
// data: it only remembers the factory and serves the /mcp route (its default).
const handler = createMcpHandler(createServer);

export default {
	fetch(request, env, ctx): Promise<Response> {
		return handler(request, env, ctx);
	},
} satisfies ExportedHandler;
