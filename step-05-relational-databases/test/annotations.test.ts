import { expect, it } from "vite-plus/test";
import { listTools } from "./rpc.ts";

// Hosts decide what to auto-approve and what to confirm from these hints,
// so a wrong hint is a safety bug, not a cosmetic one.
it("offers four tools, each read-only with an output schema", async () => {
	const tools = await listTools();
	expect(tools.map(({ name }) => name).toSorted()).toEqual([
		"answer_business_question",
		"compare_designs",
		"describe_schema",
		"list_company_members",
	]);
	for (const tool of tools) {
		expect(tool.outputSchema).toBeDefined();
		expect(tool.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
	}
});

it("offers ten questions by name, and no way to pass SQL or a company", async () => {
	const tools = Object.fromEntries((await listTools()).map((t) => [t.name, t.inputSchema]));
	expect(Object.keys(tools.answer_business_question?.properties ?? {}).toSorted()).toEqual([
		"from",
		"limit",
		"question",
		"to",
	]);
	expect(tools.answer_business_question?.properties.question?.enum).toHaveLength(10);
	expect(Object.keys(tools.compare_designs?.properties ?? {}).toSorted()).toEqual([
		"from",
		"limit",
		"question",
		"to",
	]);
	expect(tools.describe_schema?.properties).toEqual({});
});
