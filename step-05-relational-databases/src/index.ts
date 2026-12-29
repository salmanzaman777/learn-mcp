import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import type { Client } from "pg";
import { z } from "zod";
import { createAuth } from "./auth.ts";
import { withDb } from "./db.ts";
import { type Identity, identityOf, serveMcp } from "./identity.ts";
import { PAGES, renderPage } from "./pages.ts";
import {
	answerQuestion,
	COMPARISONS,
	type Comparison,
	compareDesigns,
	describeSchema,
	QUESTIONS,
	type Question,
} from "./sales.ts";

const Member = z.object({ name: z.string(), email: z.string(), role: z.string() });

// Every error says what went wrong and what the model can do next, so it can recover
// instead of guessing. Bad input never reaches these handlers: the SDK checks each
// call against its Zod schema first and returns the field and the reason as an error.
function toolError(text: string) {
	return { isError: true, content: [{ type: "text" as const, text }] };
}

// Runs one tool's queries. If the database fails, the reason goes to Workers Logs for us and the
// model gets a plain message, because the raw error can name the database's host.
async function readSales<T extends object>(
	read: (db: Client) => Promise<{ text: string; data: T }>,
) {
	try {
		const { text, data } = await withDb(env.DATABASE_URL, read);
		// A type alias without an index signature isn't assignable to a record, so spread it into one.
		return { content: [{ type: "text" as const, text }], structuredContent: { ...data } };
	} catch (error) {
		const { code, message } = error as { code?: string; message?: string };
		console.error("Sales query failed", code ?? "", message);
		return toolError(
			"The sales database didn't respond, and nothing was read. Wait a few seconds and try again; if it keeps failing, tell the user the sales service is unavailable.",
		);
	}
}

const names = <T extends string>(from: Record<T, unknown>) => Object.keys(from) as [T, ...T[]];
// One row as "month: 2026-01, revenue: 1000", for apps that show only the text.
const line = (row: object) =>
	`- ${Object.entries(row)
		.map(([name, value]) => `${name}: ${value ?? "none"}`)
		.join(", ")}`;

const MORE_ROWS =
	"More rows exist. Ask again with a higher limit (up to 50) or a shorter period to see them.";

// The tools' inputs and outputs. Built once when the Worker starts, not on every request, because
// building schemas is slow. They hold no user data, so sharing them is safe.
const PeriodInput = z.object({
	from: z.iso
		.date()
		.optional()
		.describe("First day to count, as YYYY-MM-DD. Leave out to start at the first sale."),
	to: z.iso
		.date()
		.optional()
		.describe("Last day to count, as YYYY-MM-DD, included. Leave out to end at the last sale."),
	limit: z
		.number()
		.int()
		.min(1)
		.max(50)
		.default(12)
		.describe("The most rows to return, 1 to 50. Defaults to 12, a year of months."),
});
// Dates written YYYY-MM-DD sort the same as text and as dates.
const inOrder = ({ from, to }: { from?: string; to?: string }) => !from || !to || from <= to;
const OUT_OF_ORDER = { message: "from must be on or before to", path: ["from"] };

const DescribeInput = z.object({});
const DescribeOutput = z.object({
	tables: z.array(
		z.object({
			name: z.string(),
			columns: z.array(z.object({ name: z.string(), type: z.string() })),
			keys: z.array(z.string()).describe("Primary, foreign, unique and check rules, as SQL."),
			rows: z.number().describe("How many rows this company has in the table."),
		}),
	),
});
const AnswerInput = z
	.object({
		question: z.enum(names<Question>(QUESTIONS)).describe(
			`Which question to answer. ${Object.entries(QUESTIONS)
				.map(([name, { about }]) => `${name}: ${about}.`)
				.join(" ")}`,
		),
		...PeriodInput.shape,
	})
	.refine(inOrder, OUT_OF_ORDER);
const AnswerOutput = z.object({
	question: z.string(),
	rows: z.array(z.record(z.string(), z.union([z.string(), z.number()]))),
	truncated: z.boolean().describe("True when the limit left rows out."),
	firstSale: z.string().nullable().describe("The company's first sale ever, or null if none."),
	lastSale: z.string().nullable().describe("The company's latest sale, or null if none."),
});
const CompareInput = z
	.object({
		question: z
			.enum(names<Comparison>(COMPARISONS))
			.describe("Which question to ask both designs. Each compares revenue."),
		...PeriodInput.shape,
	})
	.refine(inOrder, OUT_OF_ORDER);
const CompareOutput = z.object({
	question: z.string(),
	rows: z
		.array(
			z.object({
				label: z.string(),
				flat: z.number().nullable().describe("Revenue by the spreadsheet; null if absent there."),
				normalized: z.number().nullable().describe("Revenue by the tables; null if absent there."),
				difference: z.number().describe("normalized minus flat."),
			}),
		)
		.describe("Biggest difference first."),
	truncated: z.boolean().describe("True when the limit left rows out."),
	flatTotal: z.number().describe("All of the period, including rows the limit left out."),
	normalizedTotal: z.number().describe("All of the period, including rows the limit left out."),
	anomalies: z
		.object({
			customersWithSeveralCities: z.array(
				z.object({
					customer: z.string(),
					city: z.string(),
					rows: z.number(),
					firstOrder: z.string(),
					lastOrder: z.string(),
				}),
			),
			rowsWithSeveralProducts: z.array(z.object({ orderId: z.number(), products: z.string() })),
			productsOnOneOrderOnly: z.array(z.object({ product: z.string(), orderId: z.number() })),
		})
		.describe("Found in the whole spreadsheet, whatever the period. Up to 20 of each."),
});
const ListMembersInput = z.object({});
const ListMembersOutput = z.object({
	members: z.array(Member),
	total: z.number().describe("How many people are in the company, even if fewer are shown."),
});

// The factory runs once per request: every request gets a brand-new McpServer,
// so no request's data can leak into another's. The sales themselves live in Neon.
// `identity` was verified for this request, and is the only source of the company and user.
function createServer(identity: Identity): McpServer {
	const server = new McpServer({ name: "learn-mcp-step-05", version: "0.5.0" });

	server.registerTool(
		"describe_schema",
		{
			title: "Describe the sales database",
			description:
				"Show how the company's sales database is built: its tables, each column's name and type, the keys and rules, and how many rows the company has. Returns no sales. Use this when the user asks what data exists, how the tables relate or why the database is designed this way. To answer a question about the sales themselves, use answer_business_question; you don't need to call this first.",
			inputSchema: DescribeInput,
			outputSchema: DescribeOutput,
			annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
		},
		() =>
			readSales(async (db) => {
				const tables = await describeSchema(db, identity.orgId);
				const text = tables.map(({ name, columns, keys, rows }) =>
					[
						`${name} (${rows} rows)`,
						`  columns: ${columns.map((column) => `${column.name} ${column.type}`).join(", ")}`,
						...keys.map((key) => `  ${key}`),
					].join("\n"),
				);
				return {
					text: `${text.join("\n")}\nstaging.flat_sales is the original spreadsheet, kept for compare_designs. The other tables hold the same sales in third normal form.`,
					data: { tables },
				};
			}),
	);

	server.registerTool(
		"answer_business_question",
		{
			title: "Answer a sales question",
			description:
				"Answer one of ten questions about the signed-in user's company's sales, such as revenue per month, top products or best customers. Use this whenever the user asks about sales, orders, customers or products. Pick the closest question, and turn words like \"last month\" into from and to dates. If none of the ten fits, say what you can answer instead of guessing. The data names no currency, so don't add one.",
			inputSchema: AnswerInput,
			outputSchema: AnswerOutput,
			annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
		},
		({ question, ...period }) =>
			readSales(async (db) => {
				const data = await answerQuestion(db, identity.orgId, question, period);
				const { rows, firstSale, lastSale, truncated } = data;
				if (!firstSale) return { text: "This company has no sales yet.", data };
				const text = rows.length
					? [question, ...rows.map(line), ...(truncated ? [MORE_ROWS] : [])].join("\n")
					: `Nothing matches in that period. This company's sales run from ${firstSale} to ${lastSale}.`;
				return { text, data };
			}),
	);

	server.registerTool(
		"compare_designs",
		{
			title: "Compare the spreadsheet with the database",
			description:
				"Ask the company's original spreadsheet and its normalized tables the same revenue question, and show where the answers differ and which mistakes in the spreadsheet cause it, such as a customer listed under two cities. Use this only when the user asks about the old spreadsheet, why its numbers or cities disagree, or why the database is normalized. For an ordinary sales question use answer_business_question, which reads the correct tables.",
			inputSchema: CompareInput,
			outputSchema: CompareOutput,
			annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
		},
		({ question, ...period }) =>
			readSales(async (db) => {
				const data = await compareDesigns(db, identity.orgId, question, period);
				const { customersWithSeveralCities, rowsWithSeveralProducts, productsOnOneOrderOnly } =
					data.anomalies;
				const text = [
					`${question}: the spreadsheet adds up to ${data.flatTotal}, the normalized tables to ${data.normalizedTotal}.`,
					...data.rows.map(line),
					...(data.truncated ? [MORE_ROWS] : []),
				];
				if (rowsWithSeveralProducts.length) {
					text.push(
						"Rows with several products in one cell. Their prices are lists, not numbers, so the spreadsheet's totals leave them out:",
						...rowsWithSeveralProducts.map(line),
					);
				}
				if (customersWithSeveralCities.length) {
					text.push(
						"Customers with several cities. The city was typed again on every row, so old and new disagree. The normalized tables store it once, as on the latest order:",
						...customersWithSeveralCities.map(line),
					);
				}
				if (productsOnOneOrderOnly.length) {
					text.push(
						"Products on one order only. Deleting that order from the spreadsheet would lose the product too:",
						...productsOnOneOrderOnly.map(line),
					);
				}
				return { text: text.join("\n"), data };
			}),
	);

	server.registerTool(
		"list_company_members",
		{
			title: "List company members",
			description:
				"List the people in the signed-in user's company, with each person's name, email and role. Only company admins can use this; a member gets a 403 error. Use it when the user asks who is in their company or who its admins are.",
			inputSchema: ListMembersInput,
			outputSchema: ListMembersOutput,
			annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
		},
		async () => {
			// Checked here on every call: hiding a tool from a list doesn't stop someone calling it.
			if (identity.role !== "admin") {
				return toolError(
					"403 Forbidden: only a company admin can list its members, and this user's role is member. Don't try again; tell the user to ask an admin of their company.",
				);
			}
			// ponytail: shows the first 100 people. Add a cursor when a company outgrows that.
			let members: z.infer<typeof Member>[];
			let total: number;
			try {
				const [rows, count] = await env.AUTH_DB.batch<Record<string, unknown>>([
					env.AUTH_DB.prepare(
						"SELECT u.name, u.email, m.role FROM member m JOIN user u ON u.id = m.userId WHERE m.organizationId = ? ORDER BY m.createdAt, m.id LIMIT 100",
					).bind(identity.orgId),
					env.AUTH_DB.prepare("SELECT COUNT(*) AS total FROM member WHERE organizationId = ?").bind(
						identity.orgId,
					),
				]);
				members = z.array(Member).parse(rows?.results);
				total = Number(count?.results[0]?.total);
			} catch (error) {
				console.error("Member list failed", error);
				return toolError(
					"The member list couldn't be read. Wait a few seconds and try again; if it keeps failing, tell the user the service is unavailable.",
				);
			}
			const lines = members.map((m) => `- ${m.name} <${m.email}> (${m.role})`);
			return {
				content: [
					{ type: "text", text: `${members.length} of ${total} member(s):\n${lines.join("\n")}` },
				],
				structuredContent: { members, total },
			};
		},
	);

	return server;
}

// Built once per isolate. Safe at module level because it holds no request
// data: it only remembers the factory and serves the /mcp route (its default).
const handler = createMcpHandler(({ authInfo }) => createServer(identityOf(authInfo)), {
	// Claude and ChatGPT call from their own servers, so no web page needs to read our replies.
	// The default would tell browsers that any website may.
	corsOptions: false,
});

export default {
	async fetch(request, env): Promise<Response> {
		const { pathname, protocol, hostname } = new URL(request.url);
		// workers.dev also answers plain HTTP, where a token could be read on the way. Refuse rather
		// than redirect, so a wrongly set up app fails at once instead of leaking a token each call.
		// Local development runs on localhost, so this doesn't affect it.
		if (protocol === "http:" && hostname === new URL(env.BETTER_AUTH_URL).hostname) {
			return new Response("Use https:// instead.", { status: 403 });
		}
		// Better Auth answers its own routes and the discovery metadata clients look for.
		if (pathname.startsWith("/api/auth/") || pathname.startsWith("/.well-known/")) {
			return createAuth(env).handler(request);
		}
		if (request.method === "GET" && PAGES.has(pathname)) {
			return renderPage(createAuth(env), env.AUTH_DB, request);
		}
		if (pathname === "/mcp") return serveMcp(handler, request, env);
		return new Response("Not Found", { status: 404 });
	},
} satisfies ExportedHandler<Env>;
