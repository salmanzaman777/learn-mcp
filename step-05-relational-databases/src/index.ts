import { McpServer, ResourceNotFoundError, ResourceTemplate } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { createAuth } from "./auth.ts";
import { type Identity, identityOf, serveMcp } from "./identity.ts";
import { PAGES, renderPage } from "./pages.ts";

// One schema per shape gives the TypeScript type, the runtime check and the JSON Schema.
const Category = z
	.enum(["general", "customer", "order", "supplier", "product"])
	.describe("What the note is about. Use general when none of the others fit.");
const NoteId = z.uuid().describe("The note's ID, as returned by list_notes or create_note.");

const Note = z.object({
	id: NoteId,
	title: z.string(),
	body: z.string(),
	category: Category,
	createdAt: z.string().describe("When the note was created, ISO 8601 UTC."),
});
type Note = z.infer<typeof Note>;

// The list view keeps title and category in KV metadata, so listing never reads every note.
const NoteSummary = Note.pick({ id: true, title: true, category: true, createdAt: true });
type NoteSummary = z.infer<typeof NoteSummary>;

const Member = z.object({ name: z.string(), email: z.string(), role: z.string() });

// Every note key starts with its company and owner, so one user's keys can't reach another's.
const notePrefix = ({ orgId, userId }: Identity) => `org:${orgId}:user:${userId}:note:`;

// Each note is also a resource at note://<id>, so the host can attach it to a chat.
const noteUri = (id: string) => `note://${id}`;

// Parse rather than trust: skip any key without valid metadata instead of failing the whole list,
// and any key outside the caller's prefix, whatever cursor they sent.
function toSummaries(keys: KVNamespaceListKey<unknown>[], prefix: string): NoteSummary[] {
	return keys.flatMap((k) => {
		if (!k.name.startsWith(prefix)) return [];
		const parsed = NoteSummary.safeParse({
			id: k.name.slice(prefix.length),
			...(k.metadata as object),
		});
		return parsed.success ? [parsed.data] : [];
	});
}

// Every error says what went wrong and what the model can do next, so it can recover
// instead of guessing. Bad input never reaches these handlers: the SDK checks each
// call against its Zod schema first and returns the field and the reason as an error.
function toolError(text: string) {
	return { isError: true, content: [{ type: "text" as const, text }] };
}

function notFound(id: string) {
	return toolError(
		`No note with ID ${id}. Call list_notes to see the IDs of the notes that exist.`,
	);
}

// KV can fail (an outage, or the free plan's daily write limit). The raw error goes to
// Workers Logs for us; the model gets a plain message and whether anything changed.
function storeError(error: unknown, outcome: string) {
	console.error("KV request failed", error);
	return toolError(
		`The notes store didn't respond. ${outcome} Wait a few seconds and try again; if it keeps failing, tell the user the notes service is unavailable.`,
	);
}

// The tools' and prompt's inputs and outputs. Built once when the Worker starts, not on every
// request, because building schemas is slow. They hold no user data, so sharing them is safe.
const ListNotesInput = z.object({
	limit: z
		.number()
		.int()
		.min(1)
		.max(50)
		.default(20)
		.describe("How many notes to return, 1 to 50. Defaults to 20."),
	cursor: z
		.string()
		.max(1024)
		.optional()
		.describe("The nextCursor from a previous list_notes call, to get the next page."),
});
const ListNotesOutput = z.object({
	notes: z.array(NoteSummary),
	nextCursor: z
		.string()
		.optional()
		.describe("Pass this as cursor to get more notes. Absent on the last page."),
});
const GetNoteInput = z.object({ id: NoteId });
const CreateNoteInput = z.object({
	title: z.string().trim().min(1).max(120).describe("A short title, e.g. Call Ali Traders."),
	body: z.string().trim().min(1).max(5000).describe("The note's text, up to 5,000 characters."),
	category: Category.default("general"),
});
const DeleteNoteInput = z.object({ id: NoteId });
const DeleteNoteOutput = z.object({ id: NoteId, deleted: z.literal(true) });
const ListMembersInput = z.object({});
const ListMembersOutput = z.object({
	members: z.array(Member),
	total: z.number().describe("How many people are in the company, even if fewer are shown."),
});
const SummarizeArgs = z.object({
	// Named "tag" as the step asks; the notes' categories act as tags.
	tag: Category.optional().describe(
		"Only summarize notes in this category: general, customer, order, supplier or product. Leave empty for all notes.",
	),
});

// The factory runs once per request: every request gets a brand-new McpServer,
// so no request's data can leak into another's. The notes themselves live in KV.
// `identity` was verified for this request, and is the only source of the company and user.
function createServer(identity: Identity): McpServer {
	const prefix = notePrefix(identity);
	const key = (id: string) => prefix + id;
	const server = new McpServer({ name: "learn-mcp-step-05", version: "0.5.0" });

	server.registerTool(
		"list_notes",
		{
			title: "List notes",
			description:
				"List the signed-in user's own notes, in no particular order, showing each note's ID, title, category and creation time but not its body. Use this to find a note's ID or to see what notes exist; then call get_note to read one in full.",
			inputSchema: ListNotesInput,
			outputSchema: ListNotesOutput,
			annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
		},
		async ({ limit, cursor }) => {
			let page: KVNamespaceListResult<Omit<NoteSummary, "id">>;
			try {
				page = await env.NOTES.list({ prefix, limit, cursor });
			} catch (error) {
				// A cursor is opaque and expires, so a bad one is the likeliest cause when one was given.
				return cursor
					? toolError(
							"That cursor is invalid or has expired. Call list_notes again without a cursor to start from the first page.",
						)
					: storeError(error, "No notes were listed.");
			}
			const notes = toSummaries(page.keys, prefix);
			const nextCursor = page.list_complete ? undefined : page.cursor;
			const text =
				notes.length === 0
					? cursor
						? "No more notes: that was the last page."
						: "There are no notes yet."
					: `${notes.length} note(s):\n` +
						notes.map((n) => `- ${n.title} [${n.category}] (${n.id})`).join("\n") +
						(nextCursor ? "\nMore notes exist: call list_notes again with the cursor." : "");
			return { content: [{ type: "text", text }], structuredContent: { notes, nextCursor } };
		},
	);

	server.registerTool(
		"get_note",
		{
			title: "Read a note",
			description:
				"Read one note in full, including its body, by ID. Use this when the user wants the contents of a specific note. If you don't have the ID, call list_notes first.",
			inputSchema: GetNoteInput,
			outputSchema: Note,
			annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
		},
		async ({ id }) => {
			let note: Note | null;
			try {
				note = await env.NOTES.get<Note>(key(id), "json");
			} catch (error) {
				return storeError(error, "The note wasn't read.");
			}
			if (!note) {
				return notFound(id);
			}
			return {
				content: [{ type: "text", text: `${note.title} [${note.category}]\n\n${note.body}` }],
				structuredContent: note,
			};
		},
	);

	server.registerTool(
		"create_note",
		{
			title: "Create a note",
			description:
				"Save a new note with a title, a body and a category. Use this when the user asks you to note, remember, write down or save something. It always creates a new note and never changes an existing one.",
			inputSchema: CreateNoteInput,
			outputSchema: Note,
			annotations: {
				readOnlyHint: false,
				destructiveHint: false,
				idempotentHint: false,
				openWorldHint: false,
			},
		},
		async ({ title, body, category }) => {
			const note: Note = {
				id: crypto.randomUUID(),
				title,
				body,
				category,
				createdAt: new Date().toISOString(),
			};
			const { id, ...summary } = note;
			try {
				await env.NOTES.put(key(id), JSON.stringify(note), {
					metadata: {
						title: summary.title,
						category: summary.category,
						createdAt: summary.createdAt,
					},
				});
			} catch (error) {
				return storeError(error, "The note was not saved.");
			}
			// Tell listening clients the resource list changed (see the note on the handler below).
			handler.notify.resourcesChanged();
			return {
				content: [{ type: "text", text: `Created note "${title}" (${id}).` }],
				structuredContent: note,
			};
		},
	);

	server.registerTool(
		"delete_note",
		{
			title: "Delete a note",
			description:
				"Permanently delete one note by ID. Use this only when the user asks to delete or remove a specific note. If you don't have the ID, call list_notes first.",
			inputSchema: DeleteNoteInput,
			outputSchema: DeleteNoteOutput,
			annotations: {
				readOnlyHint: false,
				destructiveHint: true,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async ({ id }) => {
			try {
				// Check first, so deleting a wrong ID says so instead of silently succeeding.
				if ((await env.NOTES.get(key(id))) === null) {
					return notFound(id);
				}
				await env.NOTES.delete(key(id));
			} catch (error) {
				// The failure may have come after the delete reached KV, so don't claim either way.
				return storeError(
					error,
					"The note may or may not have been deleted; call get_note to check.",
				);
			}
			handler.notify.resourcesChanged();
			return {
				content: [{ type: "text", text: `Deleted note ${id}.` }],
				structuredContent: { id, deleted: true as const },
			};
		},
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

	// A resource is read, not called: the host app or the user picks which notes to attach.
	server.registerResource(
		"note",
		new ResourceTemplate("note://{id}", {
			// ponytail: resources/list gets no cursor from the SDK, so it stops at the first
			// 100 notes. Every note is still reachable by URI and through list_notes, which pages.
			// Add paging when a user has more than 100 notes.
			list: async () => {
				let page: KVNamespaceListResult<unknown>;
				try {
					page = await env.NOTES.list({ prefix, limit: 100 });
				} catch (error) {
					console.error("KV request failed", error);
					throw new Error("The notes store didn't respond. Try again in a few seconds.");
				}
				return {
					resources: toSummaries(page.keys, prefix).map((n) => ({
						uri: noteUri(n.id),
						name: n.title,
						title: n.title,
						description: `${n.category} note, created ${n.createdAt}`,
						mimeType: "text/markdown",
					})),
				};
			},
		}),
		{
			title: "Note",
			description: "One saved note: its title, category, creation time and full text.",
			mimeType: "text/markdown",
		},
		async (uri, { id }) => {
			// A malformed ID can't name a note, so it is "not found" rather than a crash.
			const parsedId = NoteId.safeParse(id);
			if (!parsedId.success) {
				throw new ResourceNotFoundError(uri.href);
			}
			let note: Note | null;
			try {
				note = await env.NOTES.get<Note>(key(parsedId.data), "json");
			} catch (error) {
				console.error("KV request failed", error);
				throw new Error("The notes store didn't respond. Try again in a few seconds.");
			}
			// The spec says a missing resource is an error, never empty contents.
			if (!note) {
				throw new ResourceNotFoundError(uri.href);
			}
			return {
				contents: [
					{
						uri: uri.href,
						mimeType: "text/markdown",
						text: `# ${note.title}\n\n_${note.category} · ${note.createdAt}_\n\n${note.body}`,
					},
				],
			};
		},
	);

	// A prompt is picked by the user (often from a slash menu). It only builds a message:
	// no KV reads, no side effects. The model then does the work with the notes tools.
	server.registerPrompt(
		"summarize_notes",
		{
			title: "Summarize my notes",
			description:
				"Summarize saved notes: key points, follow-ups and anything urgent, optionally for one category.",
			argsSchema: SummarizeArgs,
		},
		({ tag }) => ({
			messages: [
				{
					role: "user" as const,
					content: {
						type: "text" as const,
						text: [
							`Summarize my saved notes${tag ? ` in the "${tag}" category` : ""}.`,
							"Call list_notes, following nextCursor until there are no more pages.",
							tag ? `Keep only notes whose category is "${tag}".` : "",
							"Read each relevant note in full with get_note, or use the note:// resource if it is already attached.",
							"Then write a short summary grouped by category: key points, follow-ups and anything urgent, citing each note's title.",
							"If there are no matching notes, say so plainly. Never invent notes.",
						]
							.filter(Boolean)
							.join("\n"),
					},
				},
			],
		}),
	);

	return server;
}

// Built once per isolate. Safe at module level because it holds no request
// data: it only remembers the factory and serves the /mcp route (its default).
// Its notify controls publish to an in-memory bus in this isolate, so only clients
// holding a subscriptions/listen stream open on the same isolate hear a change.
// That's fine here: the notification is just a hint to re-list, and resources/list
// always reads KV fresh. The hint reaches other users' clients too, but it carries no
// note data, and re-listing only ever shows them their own notes.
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
