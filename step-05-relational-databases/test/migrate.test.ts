import { env } from "cloudflare:workers";
import { Client } from "pg";
import { afterEach, beforeEach, expect, it } from "vite-plus/test";
import { type Migration, migrate, refusePooled } from "../scripts/migrate.ts";

// Each test gets its own new, empty database on the run's Postgres.
let db: Client;

async function open(database: string): Promise<Client> {
	const url = new URL(env.DATABASE_URL);
	url.pathname = `/${database}`;
	const client = new Client({ connectionString: url.href });
	client.on("error", () => {});
	await client.connect();
	return client;
}

let name: string;
beforeEach(async () => {
	name = `migrate_${crypto.randomUUID().replaceAll("-", "")}`;
	const admin = await open("postgres");
	await admin.query(`CREATE DATABASE ${name}`);
	await admin.end();
	db = await open(name);
});
afterEach(async () => {
	await db.end();
});

const tables = async () =>
	(
		await db.query<{ tablename: string }>(
			"SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename",
		)
	).rows.map((row) => row.tablename);

const FILES: Migration[] = [
	// Only works after 0001, so running out of order would fail.
	{ name: "0002_line.sql", sql: "CREATE TABLE line (id int REFERENCES item (id));" },
	{ name: "0001_item.sql", sql: "CREATE TABLE item (\n\tid int PRIMARY KEY\n);\n" },
];

it("applies files in number order, once each", async () => {
	expect(await migrate(db, FILES)).toEqual(["0001_item.sql", "0002_line.sql"]);
	expect(await migrate(db, FILES)).toEqual([]);
	expect(await tables()).toEqual(["item", "line", "schema_migrations"]);
});

it("leaves nothing behind when a file fails halfway, and keeps the files before it", async () => {
	const broken = { name: "0003_broken.sql", sql: "CREATE TABLE half (id int); SELECT nope;" };
	await expect(migrate(db, [...FILES, broken])).rejects.toThrow("0003_broken.sql");
	expect(await tables()).toEqual(["item", "line", "schema_migrations"]);
	// Fixed, it runs: the failed try was not recorded.
	expect(await migrate(db, [...FILES, { ...broken, sql: "SELECT 1" }])).toEqual([broken.name]);
});

it("refuses a file that was edited after it ran", async () => {
	await migrate(db, FILES);
	const edited = FILES.map((file) => ({ ...file, sql: `${file.sql} -- changed` }));
	await expect(migrate(db, edited)).rejects.toThrow("0001_item.sql");
});

it("refuses to go on when a file that ran is missing", async () => {
	await migrate(db, FILES);
	await expect(migrate(db, FILES.slice(0, 1))).rejects.toThrow("0001_item.sql");
});

it("doesn't mistake Windows line endings for an edit", async () => {
	await migrate(db, FILES);
	const windows = FILES.map((file) => ({ ...file, sql: file.sql.replaceAll("\n", "\r\n") }));
	expect(await migrate(db, windows)).toEqual([]);
});

it("applies each file once when two runs start together", async () => {
	const second = await open(name);
	const applied = await Promise.all([migrate(db, FILES), migrate(second, FILES)]);
	await second.end();
	expect(applied.flat().toSorted()).toEqual(["0001_item.sql", "0002_line.sql"]);
});

it("refuses Neon's pooled address without repeating the password", () => {
	const pooled = "postgresql://me:hunter2@ep-a-1-pooler.eu.aws.neon.tech/neondb";
	expect(() => refusePooled(pooled)).toThrow(/direct/);
	expect(() => refusePooled(pooled)).not.toThrow(/hunter2/);
	expect(() => refusePooled(pooled.replace("-pooler", ""))).not.toThrow();
});
