import { env } from "cloudflare:workers";
import { beforeAll, expect, it } from "vite-plus/test";
import { createAuth } from "../src/auth.ts";
import { COMPARISONS, QUESTIONS } from "../src/sales.ts";
import { addSmallShop, withWritableDb } from "./company.ts";
import { addCompany, claimsOf, connect } from "./oauth.ts";
import { callTool } from "./rpc.ts";

// Two people in the same company: Amna is its admin, Bilal a member. Rana has another company,
// whose rows use the same IDs and share a customer's email with Amna's, so a query that forgets
// the company would mix the two up.
let amna: string;
let bilal: string;
let rana: string;

// A second token for the same person, but for another company they belong to.
async function tokenFor(token: string, orgId: string): Promise<string> {
	const signed = await createAuth(env).api.signJWT({
		body: { payload: { ...claimsOf(token), org_id: orgId } },
	});
	return signed.token;
}

beforeAll(async () => {
	amna = await connect({ id: 3000, login: "amna", name: "Amna", email: "amna@example.com" });
	const bilalAlone = await connect({
		id: 3001,
		login: "bilal",
		name: "Bilal",
		email: "bilal@example.com",
	});
	const orgId = claimsOf(amna).org_id;
	await env.AUTH_DB.prepare(
		"INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'member', ?)",
	)
		.bind(crypto.randomUUID(), orgId, claimsOf(bilalAlone).sub, new Date().toISOString())
		.run();
	bilal = await tokenFor(bilalAlone, String(orgId));

	rana = await connect({ id: 3010, login: "rana", name: "Rana", email: "rana@example.com" });
	await addSmallShop(claimsOf(amna).org_id);
	const rival = claimsOf(rana).org_id;
	await withWritableDb(async (db) => {
		const rows = {
			customers: "1, 'Rival Buyer', 'beena@shop.example', 'Rivalabad'",
			categories: "1, 'Rival Goods'",
			products: "1, 'Rival Thing', 1, 7",
			orders: "1, 1, '2026-01-10'",
			order_items: "1, 1, 1, 7",
			// Two cities and two products in a cell, so every anomaly has something to leak.
			"staging.flat_sales": `1, 1, '2026-01-10', 'Rival Buyer', 'beena@shop.example', 'Rivalabad',
				'Rival Thing; Rival Extra', 'Rival Goods; Rival Goods', '7; 7', '1; 1'`,
		};
		for (const [table, values] of Object.entries(rows)) {
			await db.query(`INSERT INTO ${table} VALUES ($1, ${values})`, [rival]);
		}
		await db.query(
			`INSERT INTO staging.flat_sales VALUES ($1, 2, 2, '2026-01-11', 'Rival Buyer',
				'beena@shop.example', 'Rivalpur', 'Rival Thing', 'Rival Goods', '7', '1')`,
			[rival],
		);
	});
});

const everyCall = [
	["describe_schema", {}] as const,
	...Object.keys(QUESTIONS).map((question) => ["answer_business_question", { question }] as const),
	...Object.keys(COMPARISONS).map((question) => ["compare_designs", { question }] as const),
];

it.each(everyCall)("%s %j shows each company its own sales only", async (tool, args) => {
	const mine = JSON.stringify(await callTool(tool, args, 1, amna));
	const theirs = JSON.stringify(await callTool(tool, args, 1, rana));
	expect(mine).not.toContain("Rival");
	expect(theirs).not.toMatch(/Anwar|Beena|Basmati|Green Tea|Oolong|Multan|Karachi/);
	// Totals carry no names, so check the numbers too: 1450 in one company and 7 in the other.
	expect(mine).not.toContain("1457");
	expect(theirs).not.toContain("1457");
	expect(mine).not.toEqual(theirs);
});

it("doesn't call a customer moved because another company has them in two cities", async () => {
	const reply = await callTool("compare_designs", { question: "revenue_by_city" }, 1, amna);
	expect(reply.result.structuredContent.anomalies).toMatchObject({
		customersWithSeveralCities: [
			{ customer: "Anwar", city: "Lahore", rows: 1 },
			{ customer: "Anwar", city: "Multan", rows: 1 },
		],
	});
});

it("ignores a company or SQL that the model adds to the input", async () => {
	const args = {
		question: "best_customers",
		sql: "SELECT 1",
		org_id: "org_demo",
		orgId: "org_demo",
	};
	const extra = await callTool("answer_business_question", args, 1, rana);
	expect(extra.result.structuredContent.rows).toEqual([
		{ customer: "Rival Buyer", city: "Rivalabad", orders: 1, revenue: 7 },
	]);
});

it("shows colleagues the same sales, and one person different sales in each company", async () => {
	const ask = async (token: string) =>
		(await callTool("answer_business_question", { question: "top_products" }, 1, token)).result
			.structuredContent.rows;
	expect(await ask(bilal)).toEqual(await ask(amna));
	const shop = await addCompany(claimsOf(amna).sub, "Amna Shop", "admin");
	expect(await ask(await tokenFor(amna, shop))).toEqual([]);
});

it("refuses list_company_members for a member, with a reason", async () => {
	const reply = await callTool("list_company_members", {}, 1, bilal);
	expect(reply.result.isError).toBe(true);
	expect(reply.result.content[0]?.text).toContain("403 Forbidden");
	expect(JSON.stringify(reply)).not.toContain("amna@example.com");
});

it("shows an admin the members of their own company only", async () => {
	await connect({ id: 3002, login: "zara", name: "Zara", email: "zara@example.com" });
	const reply = await callTool("list_company_members", {}, 1, amna);
	expect(reply.result.structuredContent).toEqual({
		members: [
			{ name: "Amna", email: "amna@example.com", role: "admin" },
			{ name: "Bilal", email: "bilal@example.com", role: "member" },
		],
		total: 2,
	});
});

it("refuses an admin on the next call after a demotion, with the same token", async () => {
	const omar = await connect({ id: 3003, login: "omar", name: "Omar", email: "omar@example.com" });
	expect((await callTool("list_company_members", {}, 1, omar)).result.isError).toBeFalsy();
	await env.AUTH_DB.prepare("UPDATE member SET role = 'member' WHERE userId = ?")
		.bind(claimsOf(omar).sub)
		.run();
	const reply = await callTool("list_company_members", {}, 1, omar);
	expect(reply.result.content[0]?.text).toContain("403 Forbidden");
});
