import { env } from "cloudflare:workers";
import type { Client } from "pg";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { withDb } from "../src/db.ts";

afterEach(() => {
	vi.restoreAllMocks();
});

it("runs a query on Postgres from inside the Workers runtime", async () => {
	const { rows } = await withDb(env.DATABASE_URL, (db) => db.query("SELECT 1 AS one"));
	expect(rows).toEqual([{ one: 1 }]);
});

it("refuses a write, because every connection is read-only", async () => {
	await expect(
		withDb(env.DATABASE_URL, (db) => db.query("CREATE TABLE should_not_exist (id int)")),
	).rejects.toMatchObject({ code: "25006" });
});

it("passes a query's error on and still closes the connection", async () => {
	let client: Client | undefined;
	await expect(
		withDb(env.DATABASE_URL, (db) => {
			client = db;
			return db.query("SELECT * FROM no_such_table");
		}),
	).rejects.toMatchObject({ code: "42P01" });
	await expect(client?.query("SELECT 1")).rejects.toThrow(/closed|not queryable/i);
});

it("logs a dropped connection instead of crashing, without its password", async () => {
	const log = vi.spyOn(console, "error").mockImplementation(() => {});
	await withDb(env.DATABASE_URL, async (db) => {
		db.emit("error", new Error("Connection terminated unexpectedly"));
	});
	expect(log).toHaveBeenCalledOnce();
	expect(JSON.stringify(log.mock.calls)).toContain("Connection terminated unexpectedly");
	expect(JSON.stringify(log.mock.calls)).not.toContain("postgres:test");
});

it("logs nothing when a call goes well", async () => {
	const log = vi.spyOn(console, "error").mockImplementation(() => {});
	await withDb(env.DATABASE_URL, (db) => db.query("SELECT 1"));
	expect(log).not.toHaveBeenCalled();
});

it("stops a query that runs longer than 5 seconds", async () => {
	const { rows } = await withDb(env.DATABASE_URL, (db) => db.query("SHOW statement_timeout"));
	expect(rows).toEqual([{ statement_timeout: "5s" }]);
});
