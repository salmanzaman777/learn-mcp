import { expect, it } from "vite-plus/test";
import { listTools } from "./rpc.ts";

// Hosts decide what to auto-approve and what to confirm from these hints,
// so a wrong hint is a safety bug, not a cosmetic one.
it("advertises an output schema and the right safety hints for every tool", async () => {
	const tools = Object.fromEntries((await listTools()).map((t) => [t.name, t]));

	expect(Object.keys(tools).toSorted()).toEqual([
		"create_note",
		"delete_note",
		"get_note",
		"list_company_members",
		"list_notes",
	]);
	for (const tool of Object.values(tools)) {
		expect(tool.outputSchema).toBeDefined();
	}
	expect(tools.list_notes?.annotations).toMatchObject({ readOnlyHint: true });
	expect(tools.get_note?.annotations).toMatchObject({ readOnlyHint: true });
	expect(tools.list_company_members?.annotations).toMatchObject({ readOnlyHint: true });
	expect(tools.create_note?.annotations).toMatchObject({
		readOnlyHint: false,
		destructiveHint: false,
	});
	expect(tools.delete_note?.annotations).toMatchObject({
		readOnlyHint: false,
		destructiveHint: true,
	});
});
