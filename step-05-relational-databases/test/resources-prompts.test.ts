import { expect, it } from "vite-plus/test";
import { callTool, rpc } from "./rpc.ts";

it("lists a new note as a resource and reads its text", async () => {
	const created = await callTool("create_note", {
		title: "Restock Pak Mills flour",
		body: "Order 40 bags before Friday.",
		category: "supplier",
	});
	const id = String(created.result.structuredContent.id);

	const listed = await rpc("resources/list", {});
	expect(listed.result?.resources).toContainEqual(
		expect.objectContaining({ uri: `note://${id}`, name: "Restock Pak Mills flour" }),
	);

	const read = await rpc("resources/read", { uri: `note://${id}` });
	expect(read.result?.contents).toEqual([
		expect.objectContaining({
			uri: `note://${id}`,
			text: expect.stringContaining("Order 40 bags before Friday."),
		}),
	]);
});

it("answers -32602 for a note that doesn't exist or a malformed ID", async () => {
	for (const uri of ["note://00000000-0000-4000-8000-000000000000", "note://not-a-uuid"]) {
		const reply = await rpc("resources/read", { uri });
		expect(reply.error?.code).toBe(-32602);
	}
});

it("builds the summarize_notes message for a category, and rejects an unknown one", async () => {
	const reply = await rpc("prompts/get", {
		name: "summarize_notes",
		arguments: { tag: "customer" },
	});
	const text = JSON.stringify(reply.result?.messages);
	expect(text).toContain("list_notes");
	expect(text).toContain("customer");

	const bad = await rpc("prompts/get", { name: "summarize_notes", arguments: { tag: "nope" } });
	expect(bad.error).toBeDefined();
});
