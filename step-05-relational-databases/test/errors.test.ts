import { env } from "cloudflare:workers";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { callTool } from "./rpc.ts";

const missingId = "3f2b6c1e-9a4d-4e8b-b1c2-7d5e6f7a8b9c";

afterEach(() => {
	vi.restoreAllMocks();
});

it("names the bad field when input breaks the schema", async () => {
	const tooLong = await callTool("create_note", { title: "a".repeat(200), body: "x" });
	expect(tooLong.result.isError).toBe(true);
	expect(tooLong.result.content[0]?.text).toContain("title");

	const badCategory = await callTool("create_note", { title: "t", body: "x", category: "misc" });
	expect(badCategory.result.content[0]?.text).toContain('"general"');

	const badId = await callTool("get_note", { id: "abc" });
	expect(badId.result.content[0]?.text).toContain("id");
});

it("points to list_notes when a note doesn't exist", async () => {
	for (const tool of ["get_note", "delete_note"]) {
		const reply = await callTool(tool, { id: missingId });
		expect(reply.result.isError).toBe(true);
		expect(reply.result.content[0]?.text).toContain("Call list_notes");
	}
});

it("says the last page was reached instead of claiming there are no notes", async () => {
	const reply = await callTool("list_notes", { cursor: "past-the-end" });
	expect(reply.result.content[0]?.text).not.toContain("no notes yet");
});

it("tells the model when a KV failure means nothing was saved", async () => {
	vi.spyOn(env.NOTES, "put").mockRejectedValue(new Error("KV put() limit exceeded for the day."));
	vi.spyOn(console, "error").mockImplementation(() => {});

	const reply = await callTool("create_note", { title: "t", body: "x" });

	expect(reply.result.isError).toBe(true);
	expect(reply.result.content[0]?.text).toContain("The note was not saved.");
	// The raw KV message is logged for us, not shown to the model.
	expect(reply.result.content[0]?.text).not.toContain("limit exceeded");
});

it("asks for a fresh list when a cursor is rejected", async () => {
	vi.spyOn(env.NOTES, "list").mockRejectedValue(new Error("Invalid cursor"));
	vi.spyOn(console, "error").mockImplementation(() => {});

	const reply = await callTool("list_notes", { cursor: "expired" });

	expect(reply.result.content[0]?.text).toContain("without a cursor");
});
