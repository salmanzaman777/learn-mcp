import { env } from "cloudflare:workers";
import { expect, it } from "vite-plus/test";
import { withDb } from "../src/db.ts";

// Other test files add companies to this table at the same time, so look at the demo's rows only.
const DEMO = "WITH demo AS (SELECT * FROM staging.flat_sales WHERE org_id = 'org_demo')";
const query = async (sql: string) =>
	(await withDb(env.DATABASE_URL, (db) => db.query(`${DEMO} ${sql}`))).rows;

it("holds a year of orders for the demo company", async () => {
	expect(
		await query(`SELECT org_id, count(DISTINCT order_no)::int AS orders,
			min(order_date)::text AS first, max(order_date)::text AS last,
			count(DISTINCT date_trunc('month', order_date))::int AS months
			FROM demo GROUP BY org_id`),
	).toEqual([
		{ org_id: "org_demo", orders: 240, first: "2026-01-02", last: "2026-12-28", months: 12 },
	]);
});

it("repeats one customer and one date on every line of an order", async () => {
	expect(
		await query(`SELECT order_no FROM demo GROUP BY org_id, order_no
			HAVING count(DISTINCT (customer_name, customer_email, customer_city, order_date)) > 1`),
	).toEqual([]);
});

it("puts several products in one cell in six rows, with matching lists", async () => {
	expect(
		await query(`SELECT count(*)::int AS rows FROM demo
			WHERE product_name LIKE '%;%'
			AND regexp_count(product_name, ';') = regexp_count(product_category, ';')
			AND regexp_count(product_name, ';') = regexp_count(unit_price, ';')
			AND regexp_count(product_name, ';') = regexp_count(quantity, ';')`),
	).toEqual([{ rows: 6 }]);
	expect(
		await query(`SELECT count(*)::int AS rows FROM demo
			WHERE concat(product_name, product_category, unit_price, quantity) LIKE '%;%'`),
	).toEqual([{ rows: 6 }]);
});

it("gives exactly one customer two cities, and the new city on their latest order", async () => {
	expect(
		await query(`SELECT customer_email, array_agg(DISTINCT customer_city) AS cities,
			(array_agg(customer_city ORDER BY order_date DESC, order_no DESC))[1] AS latest
			FROM demo GROUP BY customer_email
			HAVING count(DISTINCT customer_city) > 1`),
	).toEqual([
		{
			customer_email: "orders@alitraders.example",
			cities: ["Karachi", "Lahore"],
			latest: "Karachi",
		},
	]);
});

it("has 12 customers, and keeps an apostrophe in a name", async () => {
	expect(
		await query(`SELECT count(DISTINCT customer_email)::int AS customers,
			count(DISTINCT customer_name)::int AS names,
			bool_or(customer_name = 'O''Brien Stores') AS apostrophe FROM demo`),
	).toEqual([{ customers: 12, names: 12, apostrophe: true }]);
});

it("sells saffron in one order only, so deleting that order would lose the product", async () => {
	expect(
		await query(`SELECT order_no, product_name, product_category, unit_price, quantity
			FROM demo WHERE product_name LIKE '%Saffron%'`),
	).toEqual([
		{
			order_no: 1097,
			product_name: "Saffron 1g",
			product_category: "Spices",
			unit_price: "950.00",
			quantity: "2",
		},
	]);
});
