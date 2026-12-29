import { env } from "cloudflare:workers";
import { Client } from "pg";
import { claimsOf, connect, type GitHubUser } from "./oauth.ts";

// Runs `work` on the run's own Postgres with a connection that may write. The tools' may not.
export async function withWritableDb(work: (db: Client) => Promise<unknown>): Promise<void> {
	const db = new Client({ connectionString: env.DATABASE_URL });
	db.on("error", () => {});
	await db.connect();
	try {
		await work(db);
	} finally {
		await db.end();
	}
}

// Signs a new person in, which creates their company, and returns both.
export async function newCompany(user: GitHubUser): Promise<{ token: string; orgId: string }> {
	const token = await connect(user);
	return { token, orgId: claimsOf(token).org_id };
}

// Three sales, small enough to work every answer out by hand:
//   order 1, 10 January, Anwar: 2 Green Tea at 100 + 1 Basmati at 200 = 400
//   order 2, 20 January, Beena: 3 Basmati at 200 = 600
//   order 3, 5 March, Anwar: 5 Green Tea at 90 = 450 (it costs 100 today)
// Nobody has bought Oolong, and nothing was sold in February.
export async function addSmallShop(orgId: string): Promise<void> {
	await withWritableDb(async (db) => {
		const insert = (table: string, rows: unknown[][]) =>
			Promise.all(
				rows.map((row) =>
					db.query(
						`INSERT INTO ${table} VALUES ($1, ${row.map((_, i) => `$${i + 2}`).join(", ")})`,
						[orgId, ...row],
					),
				),
			);
		await insert("customers", [
			[1, "Anwar", "anwar@shop.example", "Multan"],
			[2, "Beena", "beena@shop.example", "Karachi"],
		]);
		await insert("categories", [
			[1, "Tea"],
			[2, "Rice"],
		]);
		await insert("products", [
			[1, "Green Tea", 1, 100],
			[2, "Basmati", 2, 200],
			[3, "Oolong", 1, 300],
		]);
		await insert("orders", [
			[1, 1, "2026-01-10"],
			[2, 2, "2026-01-20"],
			[3, 1, "2026-03-05"],
		]);
		await insert("order_items", [
			[1, 1, 2, 100],
			[1, 2, 1, 200],
			[2, 2, 3, 200],
			[3, 1, 5, 90],
		]);
		// The same sales as a spreadsheet: order 1 is in one row, and Anwar moved after it.
		await insert("staging.flat_sales", [
			[
				1,
				1,
				"2026-01-10",
				"Anwar",
				"anwar@shop.example",
				"Lahore",
				"Green Tea; Basmati",
				"Tea; Rice",
				"100; 200",
				"2; 1",
			],
			[2, 2, "2026-01-20", "Beena", "beena@shop.example", "Karachi", "Basmati", "Rice", "200", "3"],
			[3, 3, "2026-03-05", "Anwar", "anwar@shop.example", "Multan", "Green Tea", "Tea", "90", "5"],
		]);
	});
}
