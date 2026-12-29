import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { env, exports } from "cloudflare:workers";
import { afterEach, beforeAll, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import { createAuth } from "../src/auth.ts";
import { identityOf, serveMcp } from "../src/identity.ts";
import { addCompany, BASE, claimsOf, connect, RESOURCE } from "./oauth.ts";

const METADATA = `${BASE}/.well-known/oauth-protected-resource/mcp`;

// A tool that only reports who is calling, to see what a real tool handler would see.
const probe = createMcpHandler(({ authInfo }) => {
	const identity = identityOf(authInfo);
	const server = new McpServer({ name: "probe", version: "1.0.0" });
	server.registerTool(
		"probe",
		{ inputSchema: z.object({ orgId: z.string().optional() }) },
		async () => ({ content: [{ type: "text", text: JSON.stringify(identity) }] }),
	);
	return server;
});

function mcpRequest(token?: string, args: object = {}) {
	return new Request(RESOURCE, {
		method: "POST",
		headers: {
			// Every real request has a Host header; a hand-made one has to add it.
			Host: new URL(RESOURCE).host,
			"Content-Type": "application/json",
			Accept: "application/json, text/event-stream",
			...(token && { Authorization: `Bearer ${token}` }),
		},
		body: JSON.stringify({
			jsonrpc: "2.0",
			id: 1,
			method: "tools/call",
			params: { name: "probe", arguments: args },
		}),
	});
}

async function whoIs(token: string, args?: object): Promise<unknown> {
	const response = await serveMcp(probe, mcpRequest(token, args), env);
	const text = await response.text();
	expect(response.status, text).toBe(200);
	const json = text.startsWith("{") ? text : (/^data: (.*)$/m.exec(text)?.[1] ?? "");
	const reply = z
		.object({ result: z.object({ content: z.array(z.object({ text: z.string() })) }) })
		.parse(JSON.parse(json));
	return JSON.parse(reply.result.content[0].text);
}

async function expectRefused(token: string) {
	const response = await serveMcp(probe, mcpRequest(token), env);
	expect(response.status).toBe(401);
	const challenge = response.headers.get("WWW-Authenticate");
	expect(challenge).toContain('error="invalid_token"');
	expect(challenge).toContain(`resource_metadata="${METADATA}"`);
}

// Signs a token with this server's own key, so only the claim under test is wrong.
async function signToken(claims: Record<string, unknown>): Promise<string> {
	const { token } = await createAuth(env).api.signJWT({ body: { payload: claims } });
	return token;
}

const person = { id: 2000, login: "sana", name: "Sana", email: "sana@example.com" };
let token: string;
let claims: ReturnType<typeof claimsOf>;
beforeAll(async () => {
	token = await connect(person);
	claims = claimsOf(token);
});
afterEach(() => vi.useRealTimers());

it("answers a call without a token with 401 and where to sign in", async () => {
	const response = await exports.default.fetch(mcpRequest());
	expect(response.status).toBe(401);
	const challenge = response.headers.get("WWW-Authenticate");
	expect(challenge).toMatch(/^Bearer /);
	expect(challenge).toContain(`resource_metadata="${METADATA}"`);
	// No token is not an error yet: it is how the sign-in starts.
	expect(challenge).not.toContain("error=");
	expect((await exports.default.fetch(METADATA)).status).toBe(200);
});

it.each(["GET", "DELETE", "OPTIONS"])("doesn't let %s past without a token", async (method) => {
	expect((await exports.default.fetch(RESOURCE, { method })).status).toBe(401);
});

it("accepts a valid token on the real server", async () => {
	expect((await exports.default.fetch(mcpRequest(token))).status).toBe(200);
});

it("gives tools the user, company and role", async () => {
	expect(await whoIs(token)).toEqual({ userId: claims.sub, orgId: claims.org_id, role: "admin" });
});

it("ignores a company sent as a tool argument", async () => {
	expect(await whoIs(token, { orgId: "another-company" })).toMatchObject({ orgId: claims.org_id });
});

it("keeps two people calling at the same moment apart", async () => {
	const other = await connect({ ...person, id: 2001, email: "bilal@example.com" });
	const callers = Array.from({ length: 10 }, (_, i) => (i % 2 ? token : other));
	const seen = await Promise.all(callers.map((caller) => whoIs(caller)));
	seen.forEach((identity, i) =>
		expect(identity).toMatchObject({ userId: claimsOf(callers[i]).sub }),
	);
});

it("refuses an expired token", async () => {
	vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 11 * 60 * 1000 });
	await expectRefused(token);
});

it("refuses a token whose contents were changed", async () => {
	const [header, , signature] = token.split(".");
	const forged = btoa(JSON.stringify({ ...claims, org_id: "another-company" }))
		.replaceAll("+", "-")
		.replaceAll("/", "_")
		.replaceAll("=", "");
	await expectRefused(`${header}.${forged}.${signature}`);
	await expectRefused("not-a-token");
});

it("refuses a token made for another server", async () => {
	// The same token for this server works, so only the audience can be the reason.
	expect(await whoIs(await signToken({ ...claims, aud: RESOURCE }))).toBeTruthy();
	await expectRefused(await signToken({ ...claims, aud: "https://other.example.com/mcp" }));
});

it("refuses a company the user is not in, even in a correctly signed token", async () => {
	const shop = await addCompany(
		claimsOf(await connect({ ...person, id: 2002, email: "zara@example.com" })).sub,
		"Zara Shop",
		"admin",
	);
	await expectRefused(await signToken({ ...claims, org_id: shop }));
	await expectRefused(await signToken({ ...claims, org_id: undefined }));
});

it("sees a demotion and a removal on the very next call, with the same token", async () => {
	const theirs = await connect({ ...person, id: 2003, email: "omar@example.com" });
	const { sub } = claimsOf(theirs);
	expect(await whoIs(theirs)).toMatchObject({ role: "admin" });

	await env.AUTH_DB.prepare("UPDATE member SET role = 'member' WHERE userId = ?").bind(sub).run();
	expect(await whoIs(theirs)).toMatchObject({ role: "member" });

	// A role this server doesn't know gets nothing, rather than a guess.
	await env.AUTH_DB.prepare("UPDATE member SET role = 'owner' WHERE userId = ?").bind(sub).run();
	await expectRefused(theirs);

	await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ?").bind(sub).run();
	await expectRefused(theirs);
});

it("stops rather than run a tool without an identity", () => {
	expect(() => identityOf(undefined)).toThrow();
});
