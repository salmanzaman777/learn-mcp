// Copies the demo company's sales into another company, so its members have data to ask about.
// Run it with `npm run db:seed:dev -- <company ID>`. Running it again adds only what is missing.
import type { Client } from "pg";
import { connect } from "./migrate.ts";

const DEMO = "org_demo";

// Parents before children, or the foreign keys would refuse the rows. The IDs stay the same in the
// copy: the company is part of every key, so order 1001 of one company isn't order 1001 of another.
const TABLES = {
	"staging.flat_sales":
		"line_no, order_no, order_date, customer_name, customer_email, customer_city, product_name, product_category, unit_price, quantity",
	customers: "customer_id, name, email, city",
	categories: "category_id, name",
	products: "product_id, name, category_id, unit_price",
	orders: "order_id, customer_id, order_date",
	order_items: "order_id, product_id, quantity, unit_price",
};

// Returns how many rows it added to each table.
export async function copyDemo(db: Client, orgId: string): Promise<Record<string, number>> {
	const added: Record<string, number> = {};
	await db.query("BEGIN");
	try {
		for (const [table, columns] of Object.entries(TABLES)) {
			// Table and column names come from the list above. The companies are parameters.
			const { rowCount } = await db.query(
				`INSERT INTO ${table} (org_id, ${columns})
				SELECT $1, ${columns} FROM ${table} WHERE org_id = $2
				ON CONFLICT DO NOTHING`,
				[orgId, DEMO],
			);
			added[table] = rowCount ?? 0;
		}
		await db.query("COMMIT");
	} catch (error) {
		await db.query("ROLLBACK");
		throw error;
	}
	return added;
}

// The database can't know which companies exist, because those are in D1. This at least stops a
// company's name, or nothing at all, from being used as its ID.
export function checkCompany(id: string | undefined): string {
	if (!id || !/^([A-Za-z0-9]{32}|[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12})$/.test(id)) {
		throw new Error("Give your company ID, for example: npm run db:seed:dev -- <company ID>");
	}
	return id;
}

async function main() {
	const orgId = checkCompany(process.argv[2]);
	const db = await connect();
	try {
		console.log(`Rows added to company ${orgId}:`, await copyDemo(db, orgId));
	} finally {
		await db.end();
	}
}

// Only when run as a command, not when a test imports this file.
if (process.argv[1] === import.meta.filename) {
	main().catch((error: unknown) => {
		// The message only: the full error object can hold connection details.
		console.error(error instanceof Error ? error.message : "Seeding failed.");
		process.exitCode = 1;
	});
}
