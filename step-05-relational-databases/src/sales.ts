import type { Client } from "pg";

// Every SQL statement the sales tools can run. All of it is written here: a tool only ever picks
// one and fills in the parameters, so nothing the model sends becomes part of a statement.
//
// $1 is always the company, and it comes from the verified token. Nothing else keeps companies
// apart until step 6 adds row-level security, so every query must filter on it.

export type Period = { from?: string; to?: string; limit: number };
type Row = Record<string, string | number>;

// $2 and $3 are the first and last day, both included. $4 is the number of rows.
// Totals are added up as exact numerics and only the finished number becomes a float8, because pg
// hands numerics over as text.
const IN_PERIOD = "o.org_id = $1 AND o.order_date BETWEEN $2 AND $3";
const LINES = `FROM orders o
	JOIN order_items i USING (org_id, order_id)
	JOIN customers c USING (org_id, customer_id)
	JOIN products p USING (org_id, product_id)
	JOIN categories g USING (org_id, category_id)
	WHERE ${IN_PERIOD}`;
const REVENUE = "sum(i.quantity * i.unit_price)";
const MONTH = "to_char(o.order_date, 'YYYY-MM')";

// The keys are the names the model picks from, and `about` tells it what each one answers.
export const QUESTIONS = {
	monthly_revenue: {
		about: "revenue per month",
		sql: `SELECT ${MONTH} AS month, ${REVENUE}::float8 AS revenue
			${LINES} GROUP BY 1 ORDER BY 1 LIMIT $4`,
	},
	order_count_by_month: {
		about: "orders and different customers per month",
		sql: `SELECT ${MONTH} AS month, count(*)::int AS orders,
				count(DISTINCT o.customer_id)::int AS customers
			FROM orders o WHERE ${IN_PERIOD} GROUP BY 1 ORDER BY 1 LIMIT $4`,
	},
	average_order_value: {
		about: "what an order is worth on average",
		// Without HAVING, a period with no orders would give one row of zeros and blanks.
		sql: `SELECT count(DISTINCT o.order_id)::int AS orders, ${REVENUE}::float8 AS revenue,
				round(${REVENUE} / count(DISTINCT o.order_id), 2)::float8 AS average
			${LINES} HAVING count(*) > 0 LIMIT $4`,
	},
	largest_orders: {
		about: "the single orders worth the most",
		sql: `SELECT o.order_id, o.order_date::text AS order_date, c.name AS customer,
				count(*)::int AS products, ${REVENUE}::float8 AS revenue
			${LINES} GROUP BY o.order_id, o.order_date, c.name
			ORDER BY ${REVENUE} DESC, o.order_id LIMIT $4`,
	},
	top_products: {
		about: "products that brought in the most revenue",
		sql: `SELECT p.name AS product, g.name AS category, sum(i.quantity)::int AS units,
				${REVENUE}::float8 AS revenue
			${LINES} GROUP BY p.name, g.name ORDER BY ${REVENUE} DESC, p.name LIMIT $4`,
	},
	slow_products: {
		about: "products that sold the fewest units, including those that sold none",
		// Starts from products, not orders, so a product nobody bought is still in the list.
		sql: `SELECT p.name AS product, g.name AS category, coalesce(sum(s.quantity), 0)::int AS units,
				coalesce(sum(s.quantity * s.unit_price), 0)::float8 AS revenue
			FROM products p
			JOIN categories g USING (org_id, category_id)
			LEFT JOIN (
				SELECT i.* FROM order_items i JOIN orders o USING (org_id, order_id) WHERE ${IN_PERIOD}
			) s USING (org_id, product_id)
			WHERE p.org_id = $1
			GROUP BY p.name, g.name ORDER BY coalesce(sum(s.quantity), 0), p.name LIMIT $4`,
	},
	revenue_by_category: {
		about: "units and revenue per product category",
		sql: `SELECT g.name AS category, sum(i.quantity)::int AS units, ${REVENUE}::float8 AS revenue
			${LINES} GROUP BY g.name ORDER BY ${REVENUE} DESC, g.name LIMIT $4`,
	},
	best_customers: {
		about: "customers who spent the most",
		sql: `SELECT c.name AS customer, c.city, count(DISTINCT o.order_id)::int AS orders,
				${REVENUE}::float8 AS revenue
			${LINES} GROUP BY c.customer_id, c.name, c.city
			ORDER BY ${REVENUE} DESC, c.customer_id LIMIT $4`,
	},
	repeat_customers: {
		about: "customers with two or more orders, and when they first and last ordered",
		sql: `SELECT c.name AS customer, c.city, count(*)::int AS orders,
				min(o.order_date)::text AS first_order, max(o.order_date)::text AS last_order
			FROM orders o JOIN customers c USING (org_id, customer_id)
			WHERE ${IN_PERIOD} GROUP BY c.customer_id, c.name, c.city
			HAVING count(*) > 1 ORDER BY count(*) DESC, c.customer_id LIMIT $4`,
	},
	revenue_by_city: {
		about: "revenue per city, using the city each customer is in now",
		sql: `SELECT c.city, count(DISTINCT c.customer_id)::int AS customers,
				count(DISTINCT o.order_id)::int AS orders, ${REVENUE}::float8 AS revenue
			${LINES} GROUP BY c.city ORDER BY ${REVENUE} DESC, c.city LIMIT $4`,
	},
} satisfies Record<string, { about: string; sql: string }>;
export type Question = keyof typeof QUESTIONS;

// The same three questions for both designs. `key` decides which rows belong together and `label`
// is what the reader sees. f is a row of the spreadsheet.
export const COMPARISONS = {
	monthly_revenue: {
		flat: { key: "to_char(f.order_date, 'YYYY-MM')", label: "to_char(f.order_date, 'YYYY-MM')" },
		normalized: { key: MONTH, label: MONTH },
	},
	best_customers: {
		// The spreadsheet has no customer, only what was typed, so a second city is a second customer.
		flat: {
			key: "f.customer_email || '|' || f.customer_city",
			label: "f.customer_name || ', ' || f.customer_city",
		},
		normalized: { key: "c.email || '|' || c.city", label: "c.name || ', ' || c.city" },
	},
	revenue_by_city: {
		flat: { key: "f.customer_city", label: "f.customer_city" },
		normalized: { key: "c.city", label: "c.city" },
	},
};
export type Comparison = keyof typeof COMPARISONS;

function comparisonSql(question: Comparison): string {
	const { flat, normalized } = COMPARISONS[question];
	// A cell such as '100.00; 200.00' isn't a number, so a sum over the spreadsheet has to skip it.
	return `WITH flat AS (
			SELECT ${flat.key} AS key, min(${flat.label}) AS label,
				sum(f.unit_price::numeric * f.quantity::integer) AS revenue
			FROM staging.flat_sales f
			WHERE f.org_id = $1 AND f.order_date BETWEEN $2 AND $3
				AND f.unit_price NOT LIKE '%;%' AND f.quantity NOT LIKE '%;%'
			GROUP BY 1
		), normalized AS (
			SELECT ${normalized.key} AS key, min(${normalized.label}) AS label, ${REVENUE} AS revenue
			${LINES} GROUP BY 1
		)
		SELECT coalesce(n.label, f.label) AS label, f.revenue::float8 AS flat,
			n.revenue::float8 AS normalized,
			(coalesce(n.revenue, 0) - coalesce(f.revenue, 0))::float8 AS difference,
			(coalesce(sum(f.revenue) OVER (), 0))::float8 AS flat_total,
			(coalesce(sum(n.revenue) OVER (), 0))::float8 AS normalized_total
		FROM flat f FULL JOIN normalized n USING (key)
		ORDER BY abs(coalesce(n.revenue, 0) - coalesce(f.revenue, 0)) DESC, 1 LIMIT $4`;
}

// One row more than asked for shows whether the limit left anything out.
const parameters = (orgId: string, { from, to, limit }: Period) => [
	orgId,
	from ?? "-infinity",
	to ?? "infinity",
	limit + 1,
];

export async function answerQuestion(
	db: Client,
	orgId: string,
	question: Question,
	period: Period,
) {
	const { rows } = await db.query<Row>(QUESTIONS[question].sql, parameters(orgId, period));
	const { rows: range } = await db.query<{ first: string | null; last: string | null }>(
		"SELECT min(order_date)::text AS first, max(order_date)::text AS last FROM orders WHERE org_id = $1",
		[orgId],
	);
	return {
		question,
		rows: rows.slice(0, period.limit),
		truncated: rows.length > period.limit,
		firstSale: range[0]?.first ?? null,
		lastSale: range[0]?.last ?? null,
	};
}

type ComparedRow = {
	label: string;
	flat: number | null;
	normalized: number | null;
	difference: number;
	flat_total: number;
	normalized_total: number;
};

export async function compareDesigns(
	db: Client,
	orgId: string,
	question: Comparison,
	period: Period,
) {
	const { rows } = await db.query<ComparedRow>(comparisonSql(question), parameters(orgId, period));
	// ponytail: the first 20 examples of each. Enough to explain it; add a count if someone needs all.
	const cities = await db.query<{
		customer: string;
		city: string;
		rows: number;
		firstOrder: string;
		lastOrder: string;
	}>(
		`SELECT customer_name AS customer, customer_city AS city, count(*)::int AS rows,
			min(order_date)::text AS "firstOrder", max(order_date)::text AS "lastOrder"
		FROM staging.flat_sales
		WHERE org_id = $1 AND customer_email IN (
			SELECT customer_email FROM staging.flat_sales WHERE org_id = $1
			GROUP BY customer_email HAVING count(DISTINCT customer_city) > 1
		)
		GROUP BY customer_email, customer_name, customer_city
		ORDER BY customer_email, min(order_date) LIMIT 20`,
		[orgId],
	);
	const lists = await db.query<{ orderId: number; products: string }>(
		`SELECT order_no AS "orderId", product_name AS products FROM staging.flat_sales
		WHERE org_id = $1 AND product_name LIKE '%;%' ORDER BY line_no LIMIT 20`,
		[orgId],
	);
	const once = await db.query<{ product: string; orderId: number }>(
		`SELECT product, min(order_no) AS "orderId"
		FROM staging.flat_sales, string_to_table(product_name, '; ') AS product
		WHERE org_id = $1 GROUP BY product HAVING count(DISTINCT order_no) = 1
		ORDER BY product LIMIT 20`,
		[orgId],
	);
	return {
		question,
		rows: rows
			.slice(0, period.limit)
			.map(({ label, flat, normalized, difference }) => ({ label, flat, normalized, difference })),
		truncated: rows.length > period.limit,
		flatTotal: rows[0]?.flat_total ?? 0,
		normalizedTotal: rows[0]?.normalized_total ?? 0,
		anomalies: {
			customersWithSeveralCities: cities.rows,
			rowsWithSeveralProducts: lists.rows,
			productsOnOneOrderOnly: once.rows,
		},
	};
}

const TABLES = [
	"customers",
	"categories",
	"products",
	"orders",
	"order_items",
	"staging.flat_sales",
];

export async function describeSchema(db: Client, orgId: string) {
	// Read from the database itself, so the answer can't fall behind the migrations.
	const { rows: tables } = await db.query<{
		name: string;
		columns: { name: string; type: string }[];
		keys: string[];
	}>(
		`SELECT t.name,
			(SELECT json_agg(json_build_object('name', attname, 'type', format_type(atttypid, atttypmod)) ORDER BY attnum)
				FROM pg_attribute
				WHERE attrelid = t.name::regclass AND attnum > 0 AND NOT attisdropped) AS columns,
			-- Primary, foreign, unique and check rules, in that order.
			(SELECT json_agg(pg_get_constraintdef(oid) ORDER BY position(contype::text IN 'pfuc'), conname)
				FROM pg_constraint
				WHERE conrelid = t.name::regclass AND contype IN ('p', 'f', 'u', 'c')) AS keys
		FROM unnest($1::text[]) WITH ORDINALITY AS t (name, place) ORDER BY place`,
		[TABLES],
	);
	const { rows: counts } = await db.query<{ name: string; rows: number }>(
		TABLES.map(
			(name) => `SELECT '${name}' AS name, count(*)::int AS rows FROM ${name} WHERE org_id = $1`,
		).join(" UNION ALL "),
		[orgId],
	);
	return tables.map((table) => ({
		...table,
		rows: counts.find(({ name }) => name === table.name)?.rows ?? 0,
	}));
}
