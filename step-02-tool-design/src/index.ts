import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { z } from "zod";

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

// Every note key starts with this prefix, so list_notes can find them all.
const key = (id: string) => `note:${id}`;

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

// The factory runs once per request: every request gets a brand-new McpServer,
// so no request's data can leak into another's. The notes themselves live in KV.
function createServer(): McpServer {
	const server = new McpServer({ name: "learn-mcp-step-02", version: "0.2.0" });

	server.registerTool(
		"list_notes",
		{
			title: "List notes",
			description:
				"List saved notes, in no particular order, showing each note's ID, title, category and creation time but not its body. Use this to find a note's ID or to see what notes exist; then call get_note to read one in full.",
			inputSchema: z.object({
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
			}),
			outputSchema: z.object({
				notes: z.array(NoteSummary),
				nextCursor: z
					.string()
					.optional()
					.describe("Pass this as cursor to get more notes. Absent on the last page."),
			}),
			annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
		},
		async ({ limit, cursor }) => {
			let page: KVNamespaceListResult<Omit<NoteSummary, "id">>;
			try {
				page = await env.NOTES.list({ prefix: "note:", limit, cursor });
			} catch (error) {
				// A cursor is opaque and expires, so a bad one is the likeliest cause when one was given.
				return cursor
					? toolError(
							"That cursor is invalid or has expired. Call list_notes again without a cursor to start from the first page.",
						)
					: storeError(error, "No notes were listed.");
			}
			// Parse rather than trust: skip any key without valid metadata instead of failing the whole list.
			const notes = page.keys.flatMap((k) => {
				const parsed = NoteSummary.safeParse({ id: k.name.slice("note:".length), ...k.metadata });
				return parsed.success ? [parsed.data] : [];
			});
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
			inputSchema: z.object({ id: NoteId }),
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
			inputSchema: z.object({
				title: z.string().trim().min(1).max(120).describe("A short title, e.g. Call Ali Traders."),
				body: z
					.string()
					.trim()
					.min(1)
					.max(5000)
					.describe("The note's text, up to 5,000 characters."),
				category: Category.default("general"),
			}),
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
			inputSchema: z.object({ id: NoteId }),
			outputSchema: z.object({ id: NoteId, deleted: z.literal(true) }),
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
			return {
				content: [{ type: "text", text: `Deleted note ${id}.` }],
				structuredContent: { id, deleted: true as const },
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
} satisfies ExportedHandler<Env>;
