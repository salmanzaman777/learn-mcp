import { env } from "cloudflare:workers";
import { Client } from "pg";
import { expect, it } from "vite-plus/test";
import { withDb } from "../src/db.ts";

const query = async (sql: string) => (await withDb(env.DATABASE_URL, (db) => db.query(sql))).rows;

type FlatRow = Record<
	| "order_no"
	| "day"
	| "customer_email"
	| "product_name"
	| "product_category"
	| "unit_price"
	| "quantity",
	string
>;

// Splits the spreadsheet's cells here, in TypeScript, so the migrations' SQL isn't checking itself.
async function linesInSpreadsheet() {
	const rows: FlatRow[] = await query(`SELECT order_no::text, order_date::text AS day,
		customer_email, product_name, product_category, unit_price, quantity
		FROM staging.flat_sales WHERE org_id = 'org_demo'`);
	return rows.flatMap((row) => {
		const cell = (text: string) => text.split("; ");
		return cell(row.product_name).map((product, i) =>
			[
				row.order_no,
				row.day,
				row.customer_email,
				product,
				cell(row.product_category)[i],
				cell(row.unit_price)[i],
				cell(row.quantity)[i],
			].join("|"),
		);
	});
}

it("keeps every sale: same order, date, customer, product, category, price and quantity", async () => {
	const rows = await query(`SELECT concat_ws('|', o.order_id, o.order_date, c.email, p.name, g.name,
			i.unit_price, i.quantity) AS line
		FROM order_items i
		JOIN orders o USING (org_id, order_id)
		JOIN customers c USING (org_id, customer_id)
		JOIN products p USING (org_id, product_id)
		JOIN categories g USING (org_id, category_id)
		WHERE org_id = 'org_demo'`);
	const spreadsheet = await linesInSpreadsheet();
	expect(spreadsheet.length).toBeGreaterThan(467);
	expect(rows.map((row) => row.line).toSorted()).toEqual(spreadsheet.toSorted());
});

it("adds up to the same revenue as the spreadsheet", async () => {
	// In whole paisa, so adding thousands of prices can't drift.
	const expected = (await linesInSpreadsheet())
		.map((line) => line.split("|"))
		.reduce((sum, line) => sum + Math.round(Number(line[5]) * 100) * Number(line[6]), 0);
	const [row] = await query(
		"SELECT (sum(unit_price * quantity) * 100)::bigint::text AS total FROM order_items WHERE org_id = 'org_demo'",
	);
	expect(row.total).toBe(String(expected));
});

it("stores each customer, category and product once", async () => {
	expect(
		await query(`SELECT
			(SELECT count(*)::int FROM customers WHERE org_id = 'org_demo') AS customers,
			(SELECT count(*)::int FROM categories WHERE org_id = 'org_demo') AS categories,
			(SELECT count(*)::int FROM products WHERE org_id = 'org_demo') AS products,
			(SELECT count(*)::int FROM orders WHERE org_id = 'org_demo') AS orders`),
	).toEqual([{ customers: 12, categories: 6, products: 15, orders: 240 }]);
});

it("keeps the city from the latest order, and the apostrophe", async () => {
	expect(
		await query(`SELECT name, city FROM customers WHERE org_id = 'org_demo'
			AND name IN ('Ali Traders', 'O''Brien Stores') ORDER BY name`),
	).toEqual([
		{ name: "Ali Traders", city: "Karachi" },
		{ name: "O'Brien Stores", city: "Karachi" },
	]);
});

it("gives a product today's price and leaves the price of past sales alone", async () => {
	expect(
		await query(`SELECT p.unit_price AS now, array_agg(DISTINCT i.unit_price::text) AS sold_at
			FROM products p JOIN order_items i USING (org_id, product_id)
			WHERE org_id = 'org_demo' AND p.name = 'Basmati Rice 5kg' GROUP BY p.unit_price`),
	).toEqual([{ now: "1990.00", sold_at: ["1850.00", "1990.00"] }]);
});

it("leaves only the five tables, with the spreadsheet kept for comparison", async () => {
	expect(
		await query(`SELECT schemaname || '.' || tablename AS name FROM pg_tables
			WHERE schemaname IN ('public', 'staging') ORDER BY 1`),
	).toEqual(
		[
			"public.categories",
			"public.customers",
			"public.order_items",
			"public.orders",
			"public.products",
			"public.schema_migrations",
			"staging.flat_sales",
		].map((name) => ({ name })),
	);
});

it("puts the company in every primary, foreign and unique key", async () => {
	const keys = await query(`SELECT conrelid::regclass || ' ' || conname AS key,
			(SELECT attname FROM pg_attribute WHERE attrelid = conrelid AND attnum = conkey[1]) AS first_column
		FROM pg_constraint
		WHERE contype IN ('p', 'f', 'u') AND connamespace = 'public'::regnamespace
			AND conrelid <> 'schema_migrations'::regclass`);
	// 5 primary keys, 4 links and 3 names or emails that must be unique.
	expect(keys).toHaveLength(12);
	expect(keys.filter((key) => key.first_column !== "org_id")).toEqual([]);
});

// Tries a change that a rule should refuse, and returns the Postgres error code.
async function refusal(sql: string): Promise<string | undefined> {
	const db = new Client({ connectionString: env.DATABASE_URL });
	db.on("error", () => {});
	await db.connect();
	try {
		await db.query("BEGIN");
		// Another company with its own category, product, customer and order.
		await db.query(`INSERT INTO categories VALUES ('org_other', 9001, 'Toys');
			INSERT INTO products VALUES ('org_other', 9001, 'Kite', 9001, 100);
			INSERT INTO customers VALUES ('org_other', 9001, 'Zed', 'zed@zed.example', 'Lahore');
			INSERT INTO orders VALUES ('org_other', 9001, 9001, '2026-01-01');`);
		await db.query(sql);
		return undefined;
	} catch (error) {
		return (error as { code?: string }).code;
	} finally {
		await db.query("ROLLBACK");
		await db.end();
	}
}

const FOREIGN_KEY = "23503";
const NOT_NULL = "23502";
const UNIQUE = "23505";
const CHECK = "23514";

it.each([
	[
		"a line on another company's order",
		"INSERT INTO order_items VALUES ('org_other', 1001, 9001, 1, 1)",
		FOREIGN_KEY,
	],
	[
		"a line for another company's product",
		"INSERT INTO order_items VALUES ('org_other', 9001, 1, 1, 1)",
		FOREIGN_KEY,
	],
	[
		"an order for another company's customer",
		"INSERT INTO orders VALUES ('org_other', 9002, 1, '2026-01-01')",
		FOREIGN_KEY,
	],
	[
		"a product in another company's category",
		"INSERT INTO products VALUES ('org_other', 9002, 'Ball', 1, 5)",
		FOREIGN_KEY,
	],
	[
		"deleting a customer who has orders",
		"DELETE FROM customers WHERE org_id = 'org_demo' AND name = 'Ali Traders'",
		FOREIGN_KEY,
	],
	["a quantity of 0", "INSERT INTO order_items VALUES ('org_other', 9001, 9001, 0, 1)", CHECK],
	["a negative price", "INSERT INTO order_items VALUES ('org_other', 9001, 9001, 1, -1)", CHECK],
	[
		"a price that is not a number",
		"INSERT INTO order_items VALUES ('org_other', 9001, 9001, 1, 'NaN')",
		CHECK,
	],
	["an empty name", "INSERT INTO categories VALUES ('org_other', 9002, ' ')", CHECK],
	[
		"an email in capitals",
		"INSERT INTO customers VALUES ('org_other', 9002, 'Z', 'ZED@zed.example', 'Lahore')",
		CHECK,
	],
	["an order with no date", "INSERT INTO orders VALUES ('org_other', 9002, 9001, NULL)", NOT_NULL],
	[
		"the same email twice",
		"INSERT INTO customers VALUES ('org_other', 9002, 'Z', 'zed@zed.example', 'Lahore')",
		UNIQUE,
	],
	[
		"the same product twice on one order",
		"INSERT INTO order_items VALUES ('org_other', 9001, 9001, 1, 1), ('org_other', 9001, 9001, 2, 1)",
		UNIQUE,
	],
])("refuses %s", async (_what, sql, code) => {
	expect(await refusal(sql)).toBe(code);
});

it("lets two companies use the same email and product name", async () => {
	expect(
		await refusal(`INSERT INTO customers VALUES ('org_other', 9002, 'Ali', 'orders@alitraders.example', 'Lahore');
			INSERT INTO products VALUES ('org_other', 9002, 'Sugar 1kg', 9001, 160)`),
	).toBeUndefined();
});

it("numbers a new order after the ones from the spreadsheet", async () => {
	expect(
		await refusal(`INSERT INTO orders (org_id, customer_id, order_date)
			SELECT org_id, customer_id, '2026-12-29' FROM customers WHERE org_id = 'org_demo'`),
	).toBeUndefined();
});
