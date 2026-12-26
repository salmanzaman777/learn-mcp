import { env } from "cloudflare:workers";
import { afterEach, beforeAll, expect, it, vi } from "vite-plus/test";
import { createAuth } from "../src/auth.ts";
import { addCompany, claimsOf, connect } from "./oauth.ts";
import { callTool, rpc } from "./rpc.ts";

// Two people in the same company: Amna is its admin, Bilal a member.
let amna: string;
let bilal: string;
let noteId: string;
const SECRET = "Ali Traders pays late.";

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

	const created = await callTool("create_note", { title: "Private", body: SECRET }, 1, amna);
	noteId = String(created.result.structuredContent.id);
});
afterEach(() => {
	vi.restoreAllMocks();
});

it("stores a note under its company and owner", async () => {
	const { sub, org_id } = claimsOf(amna);
	expect(await env.NOTES.get(`org:${org_id}:user:${sub}:note:${noteId}`)).toContain(SECRET);
});

it("doesn't let a colleague list, read or delete another user's note", async () => {
	const list = await callTool("list_notes", {}, 1, bilal);
	expect(list.result.structuredContent.notes).toEqual([]);

	for (const tool of ["get_note", "delete_note"]) {
		const reply = await callTool(tool, { id: noteId }, 1, bilal);
		expect(reply.result.isError).toBe(true);
		expect(JSON.stringify(reply)).not.toContain(SECRET);
	}
	// Still there for its owner, so the delete really did nothing.
	const mine = await callTool("get_note", { id: noteId }, 1, amna);
	expect(mine.result.structuredContent.body).toBe(SECRET);
});

it("doesn't leak another user's note through note:// resources", async () => {
	const listed = await rpc("resources/list", {}, bilal);
	expect(listed.result?.resources).toEqual([]);
	const read = await rpc("resources/read", { uri: `note://${noteId}` }, bilal);
	expect(read.error?.code).toBe(-32602);
	expect((await rpc("resources/read", { uri: `note://${noteId}` }, amna)).error).toBeUndefined();
});

it("keeps one person's notes separate between their companies", async () => {
	const shop = await addCompany(claimsOf(amna).sub, "Amna Shop", "admin");
	const amnaAtShop = await tokenFor(amna, shop);
	expect((await callTool("list_notes", {}, 1, amnaAtShop)).result.structuredContent.notes).toEqual(
		[],
	);
	expect((await callTool("get_note", { id: noteId }, 1, amnaAtShop)).result.isError).toBe(true);
});

it("drops any key outside the caller's prefix, whatever the store returns", async () => {
	const { sub, org_id } = claimsOf(amna);
	const name = `org:${org_id}:user:${sub}:note:${noteId}`;
	const metadata = { title: "Private", category: "general", createdAt: "2026-12-26T00:00:00Z" };
	vi.spyOn(env.NOTES, "list").mockResolvedValue({
		keys: [{ name, metadata }],
		list_complete: true,
		cacheStatus: null,
	});
	const list = await callTool("list_notes", { cursor: "from-someone-else" }, 1, bilal);
	expect(list.result.structuredContent.notes).toEqual([]);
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
