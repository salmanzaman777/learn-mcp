import { expect, it } from "vite-plus/test";
import { callTool } from "./rpc.ts";

it("creates, lists, reads and deletes a note through KV", async () => {
	const created = await callTool("create_note", {
		title: "Call Ali Traders",
		body: "Ask about the late invoice for order 1042.",
		category: "customer",
	});
	const note = created.result.structuredContent;
	expect(note).toMatchObject({ title: "Call Ali Traders", category: "customer" });

	const listed = await callTool("list_notes", {});
	expect(listed.result.structuredContent.notes).toContainEqual(
		expect.objectContaining({ id: note.id, title: "Call Ali Traders", category: "customer" }),
	);

	const got = await callTool("get_note", { id: note.id });
	expect(got.result.structuredContent).toEqual(note);

	const deleted = await callTool("delete_note", { id: note.id });
	expect(deleted.result.structuredContent).toEqual({ id: note.id, deleted: true });

	const gone = await callTool("get_note", { id: note.id });
	expect(gone.result.isError).toBe(true);
	expect(gone.result.content[0].text).toContain("list_notes");
});

it("rejects input outside the schema", async () => {
	const reply = await callTool("create_note", { title: "", body: "x" });
	expect(reply.result.isError).toBe(true);
});
