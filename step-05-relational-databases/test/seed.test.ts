import { env } from "cloudflare:workers";
import { Client } from "pg";
import { afterEach, beforeEach, expect, it } from "vite-plus/test";
import { checkCompany, copyDemo } from "../scripts/seed.ts";

let db: Client;
beforeEach(async () => {
	db = new Client({ connectionString: env.DATABASE_URL });
	db.on("error", () => {});
	await db.connect();
});
afterEach(async () => {
	await db.end();
});

const TABLES = [
	"staging.flat_sales",
	"customers",
	"categories",
	"products",
	"orders",
	"order_items",
];

// Everything one company has, without the company itself, so two companies can be compared.
async function contents(orgId: string) {
	const all: Record<string, unknown> = {};
	for (const table of TABLES) {
		const { rows } = await db.query(
			`SELECT to_jsonb(t) - 'org_id' AS row FROM ${table} t WHERE org_id = $1 ORDER BY 1`,
			[orgId],
		);
		all[table] = rows;
	}
	return all;
}

it("copies the whole demo company, once, and leaves the demo as it was", async () => {
	const mine = crypto.randomUUID();
	const demo = await contents("org_demo");
	expect((await copyDemo(db, mine)).orders).toBe(240);
	expect(await contents(mine)).toEqual(demo);

	expect(await copyDemo(db, mine)).toEqual(Object.fromEntries(TABLES.map((table) => [table, 0])));
	expect(await contents(mine)).toEqual(demo);
	expect(await contents("org_demo")).toEqual(demo);
});

it("keeps a change I made to my copy when it runs again", async () => {
	const mine = crypto.randomUUID();
	await copyDemo(db, mine);
	await db.query(
		"UPDATE customers SET city = 'Multan' WHERE org_id = $1 AND name = 'Ali Traders'",
		[mine],
	);
	await copyDemo(db, mine);
	const { rows } = await db.query(
		"SELECT city FROM customers WHERE org_id = $1 AND name = 'Ali Traders'",
		[mine],
	);
	expect(rows).toEqual([{ city: "Multan" }]);
});

it("copies nothing when one table fails", async () => {
	const mine = crypto.randomUUID();
	// The same email under another ID, so the demo's customer is skipped and their orders have no owner.
	await db.query(
		"INSERT INTO customers VALUES ($1, 9001, 'Ali', 'orders@alitraders.example', 'Lahore')",
		[mine],
	);
	await expect(copyDemo(db, mine)).rejects.toThrow(/foreign key/);
	const { rows } = await db.query("SELECT count(*)::int AS n FROM categories WHERE org_id = $1", [
		mine,
	]);
	expect(rows).toEqual([{ n: 0 }]);
});

it("accepts a company ID only, not a name, the demo or nothing", () => {
	const id = crypto.randomUUID();
	expect(checkCompany(id)).toBe(id);
	expect(checkCompany("Zk3vN0qT8yLr5uWm2XcJd7PfHb1SgAe4")).toBeTruthy();
	for (const wrong of [undefined, "", "org_demo", "My Company", "my-company"]) {
		expect(() => checkCompany(wrong)).toThrow(/company ID/);
	}
});
