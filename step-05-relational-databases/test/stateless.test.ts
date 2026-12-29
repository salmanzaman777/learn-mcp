import { expect, it } from "vite-plus/test";
import { addSmallShop, newCompany } from "./company.ts";
import { callTool } from "./rpc.ts";

it("keeps 20 calls at once from two companies apart", async () => {
	const shop = await newCompany({ id: 5000, login: "a", name: "A", email: "a@example.com" });
	const empty = await newCompany({ id: 5001, login: "b", name: "B", email: "b@example.com" });
	await addSmallShop(shop.orgId);

	const replies = await Promise.all(
		Array.from({ length: 20 }, (_, i) =>
			callTool(
				"answer_business_question",
				{ question: "average_order_value" },
				i,
				i % 2 ? empty.token : shop.token,
			),
		),
	);

	replies.forEach((reply, i) => {
		expect(reply.id).toBe(i);
		expect(reply.result.structuredContent.rows).toEqual(
			i % 2 ? [] : [{ orders: 3, revenue: 1450, average: 483.33 }],
		);
	});
});
