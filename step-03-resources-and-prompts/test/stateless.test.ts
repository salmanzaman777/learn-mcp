import { expect, it } from "vite-plus/test";
import { callTool } from "./rpc.ts";

it("keeps 20 concurrent create_note calls apart", async () => {
	const titles = Array.from({ length: 20 }, (_, i) => `Note ${i}`);

	const replies = await Promise.all(
		titles.map((title, i) => callTool("create_note", { title, body: `Body ${i}` }, i)),
	);

	replies.forEach((reply, i) => {
		expect(reply.id).toBe(i);
		expect(reply.result.structuredContent).toMatchObject({ title: titles[i], body: `Body ${i}` });
	});
});
