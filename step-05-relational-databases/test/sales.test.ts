import { Client } from "pg";
import { afterEach, beforeAll, expect, it, vi } from "vite-plus/test";
import { copyDemo } from "../scripts/seed.ts";
import { addSmallShop, newCompany, withWritableDb } from "./company.ts";
import { callTool } from "./rpc.ts";

let shop: string;
let demo: string;
let empty: string;

beforeAll(async () => {
	const small = await newCompany({ id: 4000, login: "s", name: "S", email: "s@example.com" });
	await addSmallShop(small.orgId);
	shop = small.token;
	const large = await newCompany({ id: 4001, login: "d", name: "D", email: "d@example.com" });
	await withWritableDb((db) => copyDemo(db, large.orgId));
	demo = large.token;
	empty = (await newCompany({ id: 4002, login: "e", name: "E", email: "e@example.com" })).token;
});
afterEach(() => {
	vi.restoreAllMocks();
});

const ask = async (args: object, token = shop) =>
	(await callTool("answer_business_question", args, 1, token)).result;
const compare = async (args: object, token = demo) =>
	(await callTool("compare_designs", args, 1, token)).result;

it.each([
	[
		"monthly_revenue",
		[
			{ month: "2026-01", revenue: 1000 },
			{ month: "2026-03", revenue: 450 },
		],
	],
	[
		"order_count_by_month",
		[
			{ month: "2026-01", orders: 2, customers: 2 },
			{ month: "2026-03", orders: 1, customers: 1 },
		],
	],
	["average_order_value", [{ orders: 3, revenue: 1450, average: 483.33 }]],
	[
		"largest_orders",
		[
			{ order_id: 2, order_date: "2026-01-20", customer: "Beena", products: 1, revenue: 600 },
			{ order_id: 3, order_date: "2026-03-05", customer: "Anwar", products: 1, revenue: 450 },
			{ order_id: 1, order_date: "2026-01-10", customer: "Anwar", products: 2, revenue: 400 },
		],
	],
	[
		"top_products",
		[
			{ product: "Basmati", category: "Rice", units: 4, revenue: 800 },
			{ product: "Green Tea", category: "Tea", units: 7, revenue: 650 },
		],
	],
	[
		"slow_products",
		[
			{ product: "Oolong", category: "Tea", units: 0, revenue: 0 },
			{ product: "Basmati", category: "Rice", units: 4, revenue: 800 },
			{ product: "Green Tea", category: "Tea", units: 7, revenue: 650 },
		],
	],
	[
		"revenue_by_category",
		[
			{ category: "Rice", units: 4, revenue: 800 },
			{ category: "Tea", units: 7, revenue: 650 },
		],
	],
	[
		"best_customers",
		[
			{ customer: "Anwar", city: "Multan", orders: 2, revenue: 850 },
			{ customer: "Beena", city: "Karachi", orders: 1, revenue: 600 },
		],
	],
	[
		"repeat_customers",
		[
			{
				customer: "Anwar",
				city: "Multan",
				orders: 2,
				first_order: "2026-01-10",
				last_order: "2026-03-05",
			},
		],
	],
	[
		"revenue_by_city",
		[
			{ city: "Multan", customers: 1, orders: 2, revenue: 850 },
			{ city: "Karachi", customers: 1, orders: 1, revenue: 600 },
		],
	],
])("answers %s as worked out by hand", async (question, rows) => {
	const answer = await ask({ question });
	expect(answer.structuredContent).toEqual({
		question,
		rows,
		truncated: false,
		firstSale: "2026-01-10",
		lastSale: "2026-03-05",
	});
});

it("counts both the first and the last day of a period", async () => {
	const answer = await ask({ question: "monthly_revenue", from: "2026-01-20", to: "2026-03-05" });
	expect(answer.structuredContent.rows).toEqual([
		{ month: "2026-01", revenue: 600 },
		{ month: "2026-03", revenue: 450 },
	]);
});

it("counts a product nobody bought in the period as 0, not as missing", async () => {
	const answer = await ask({ question: "slow_products", from: "2026-03-01" });
	expect(answer.structuredContent.rows).toEqual([
		{ product: "Basmati", category: "Rice", units: 0, revenue: 0 },
		{ product: "Oolong", category: "Tea", units: 0, revenue: 0 },
		{ product: "Green Tea", category: "Tea", units: 5, revenue: 450 },
	]);
});

it("says when the limit left rows out, and fits a year of months by default", async () => {
	const one = await ask({ question: "top_products", limit: 1 });
	expect(one.structuredContent).toMatchObject({ rows: [{ product: "Basmati" }], truncated: true });
	expect(one.content[0]?.text).toContain("higher limit");
	const year = await ask({ question: "monthly_revenue" }, demo);
	expect(year.structuredContent.rows).toHaveLength(12);
	expect(year.structuredContent.truncated).toBe(false);
});

it("tells an empty period from a company with no sales", async () => {
	const february = await ask({
		question: "average_order_value",
		from: "2026-02-01",
		to: "2026-02-28",
	});
	expect(february.isError).toBeFalsy();
	expect(february.structuredContent.rows).toEqual([]);
	expect(february.content[0]?.text).toContain("2026-01-10 to 2026-03-05");

	const none = await ask({ question: "top_products" }, empty);
	expect(none.isError).toBeFalsy();
	expect(none.structuredContent).toMatchObject({ rows: [], firstSale: null, lastSale: null });
	expect(none.content[0]?.text).toContain("no sales yet");
});

it.each([
	["an unknown question", { question: "profit" }, "question"],
	["SQL in place of a question", { question: "SELECT * FROM customers" }, "question"],
	["a date that doesn't exist", { question: "top_products", from: "2026-02-30" }, "from"],
	[
		"a period that ends before it starts",
		{ question: "top_products", from: "2026-03-01", to: "2026-01-01" },
		"from must be on or before to",
	],
	["too high a limit", { question: "top_products", limit: 51 }, "limit"],
])("refuses %s and names the field", async (_what, args, field) => {
	const answer = await ask(args);
	expect(answer.isError).toBe(true);
	expect(answer.content[0]?.text).toContain(field);
});

it("shows how the spreadsheet splits a customer who moved", async () => {
	const { structuredContent } = await compare({ question: "best_customers", limit: 50 });
	const ali = (structuredContent.rows as { label: string }[]).filter((row) =>
		row.label.startsWith("Ali Traders"),
	);
	expect(ali).toEqual([
		expect.objectContaining({ label: "Ali Traders, Karachi", normalized: 521570 }),
		expect.objectContaining({ label: "Ali Traders, Lahore", normalized: null }),
	]);
	expect(structuredContent.normalizedTotal).toBe(3556250);
	expect(structuredContent.flatTotal).toBeLessThan(3556250);
});

it("reports the evidence for each anomaly in the spreadsheet", async () => {
	const { structuredContent, content } = await compare({ question: "revenue_by_city" });
	expect(structuredContent.anomalies).toMatchObject({
		customersWithSeveralCities: [
			{
				customer: "Ali Traders",
				city: "Lahore",
				rows: 42,
				firstOrder: "2026-01-20",
				lastOrder: "2026-10-04",
			},
			{
				customer: "Ali Traders",
				city: "Karachi",
				rows: 29,
				firstOrder: "2026-08-23",
				lastOrder: "2026-12-17",
			},
		],
		productsOnOneOrderOnly: [{ product: "Saffron 1g", orderId: 1097 }],
	});
	const { rowsWithSeveralProducts } = structuredContent.anomalies as Record<string, object[]>;
	expect(rowsWithSeveralProducts).toHaveLength(6);
	expect(content[0]?.text).toContain("Ali Traders");
});

it("compares both designs as worked out by hand", async () => {
	const { structuredContent } = await compare({ question: "revenue_by_city" }, shop);
	// Order 1's row holds two prices, so the spreadsheet can't add its 400.
	expect(structuredContent).toMatchObject({
		rows: [
			{ label: "Multan", flat: 450, normalized: 850, difference: 400 },
			{ label: "Karachi", flat: 600, normalized: 600, difference: 0 },
		],
		flatTotal: 1050,
		normalizedTotal: 1450,
		truncated: false,
	});
	const months = await compare({ question: "monthly_revenue", to: "2026-01-31" }, shop);
	expect(months.structuredContent.rows).toEqual([
		{ label: "2026-01", flat: 600, normalized: 1000, difference: 400 },
	]);
});

it("compares nothing, without an error, for a company with no sales", async () => {
	const { isError, structuredContent } = await compare({ question: "monthly_revenue" }, empty);
	expect(isError).toBeFalsy();
	expect(structuredContent).toMatchObject({ rows: [], flatTotal: 0, normalizedTotal: 0 });
});

it("describes the tables, columns and keys, with this company's row counts", async () => {
	const { structuredContent } = (await callTool("describe_schema", {}, 1, shop)).result;
	const tables = structuredContent.tables as {
		name: string;
		rows: number;
		columns: object[];
		keys: string[];
	}[];
	expect(Object.fromEntries(tables.map(({ name, rows }) => [name, rows]))).toEqual({
		categories: 2,
		customers: 2,
		order_items: 4,
		orders: 3,
		products: 3,
		"staging.flat_sales": 3,
	});
	const orders = tables.find(({ name }) => name === "orders");
	expect(orders?.columns).toEqual([
		{ name: "org_id", type: "text" },
		{ name: "order_id", type: "integer" },
		{ name: "customer_id", type: "integer" },
		{ name: "order_date", type: "date" },
	]);
	expect(orders?.keys).toEqual([
		"PRIMARY KEY (org_id, order_id)",
		"FOREIGN KEY (org_id, customer_id) REFERENCES customers(org_id, customer_id)",
	]);
	// The shape only, never what is in it.
	expect(JSON.stringify(tables)).not.toContain("Anwar");
});

it.each(["describe_schema", "answer_business_question", "compare_designs"])(
	"%s gives a plain message, without the host or password, when the database can't be reached",
	async (tool) => {
		vi.spyOn(Client.prototype, "connect").mockImplementation(() =>
			Promise.reject(new Error("getaddrinfo ENOTFOUND ep-secret-host hunter2")),
		);
		vi.spyOn(console, "error").mockImplementation(() => {});
		const { result } = await callTool(tool, { question: "monthly_revenue" }, 1, shop);
		expect(result.isError).toBe(true);
		expect(result.content[0]?.text).toContain("try again");
		expect(JSON.stringify(result)).not.toMatch(/ep-secret-host|hunter2/);
	},
);
