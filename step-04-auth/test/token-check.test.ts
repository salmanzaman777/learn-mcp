import { env, exports } from "cloudflare:workers";
import { beforeAll, expect, it } from "vite-plus/test";
import { createAuth } from "../src/auth.ts";
import { serveMcp } from "../src/identity.ts";
import { BASE, claimsOf, connect, RESOURCE } from "./oauth.ts";

// /mcp checks most tokens without building all of Better Auth. These tests hold that shortcut to
// the same rules as the full check.

let token: string;
let claims: ReturnType<typeof claimsOf>;
beforeAll(async () => {
	token = await connect({ id: 5000, login: "tok", name: "Tok", email: "tok@example.com" });
	claims = claimsOf(token);
});

function call(bearer: string, scheme = "Bearer") {
	return exports.default.fetch(RESOURCE, {
		method: "POST",
		headers: {
			Host: new URL(BASE).host,
			"Content-Type": "application/json",
			Accept: "application/json, text/event-stream",
			Authorization: `${scheme} ${bearer}`,
		},
		body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
	});
}

async function signToken(payload: Record<string, unknown>): Promise<string> {
	return (await createAuth(env).api.signJWT({ body: { payload } })).token;
}

it("checks a valid token without building the whole sign-in server", async () => {
	// createAuth refuses to start without its GitHub settings, so this only works if it isn't used.
	const handler = { fetch: async () => new Response("reached") };
	const request = new Request(RESOURCE, { headers: { Authorization: `Bearer ${token}` } });
	const response = await serveMcp(handler, request, { ...env, GITHUB_CLIENT_ID: "" });
	expect(await response.text()).toBe("reached");
});

it.each([
	["another issuer", { iss: "https://other.example.com" }],
	["no app", { azp: undefined }],
	["an expiry in the past", { exp: 1_700_000_000 }],
	// A token tied to a key must come with proof of that key, not as a plain bearer token.
	["a sender key but no proof", { cnf: { jkt: "0ZcOCORZNYy-DWpqq30jZyJGHTN0d2HglBV3uiguA4I" } }],
])("refuses a correctly signed token with %s", async (_, change) => {
	expect((await call(await signToken({ ...claims, aud: RESOURCE }))).status).toBe(200);
	const response = await call(await signToken({ ...claims, aud: RESOURCE, ...change }));
	expect(response.status).toBe(401);
	expect(response.headers.get("WWW-Authenticate")).toContain("invalid_token");
});

it("refuses a token once its signing key has expired or gone", async () => {
	const before = await env.AUTH_DB.prepare("SELECT * FROM jwks").all();
	expect(before.results.length).toBeGreaterThan(0);
	await env.AUTH_DB.prepare("UPDATE jwks SET expiresAt = ?").bind("2020-01-01T00:00:00.000Z").run();
	expect((await call(token)).status).toBe(401);
	await env.AUTH_DB.prepare("DELETE FROM jwks").run();
	expect((await call(token)).status).not.toBe(200);
});
