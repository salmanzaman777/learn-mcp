import { env } from "cloudflare:workers";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import {
	addCompany,
	BASE,
	Browser,
	CLAUDE_CALLBACK,
	CLAUDE_CLIENT,
	claimsOf,
	fakeOutsideWorld,
	RESOURCE,
} from "./oauth.ts";

const ISSUER = `${BASE}/api/auth`;
const person = (id: number) => ({
	id,
	login: `user${id}`,
	name: `User ${id}`,
	email: `user${id}@example.com`,
});

let outside: ReturnType<typeof fakeOutsideWorld>;
beforeEach(() => {
	outside = fakeOutsideWorld();
});
afterEach(() => vi.restoreAllMocks());

const companiesOf = async (userId: string) =>
	(
		await env.AUTH_DB.prepare(
			"SELECT o.id, o.name, m.role FROM member m JOIN organization o ON o.id = m.organizationId WHERE m.userId = ?",
		)
			.bind(userId)
			.all<{ id: string; name: string; role: string }>()
	).results;

it("publishes where to sign in for /mcp", async () => {
	const browser = new Browser();
	for (const path of ["", "/mcp"]) {
		const response = await browser.fetch(`/.well-known/oauth-protected-resource${path}`);
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			resource: RESOURCE,
			authorization_servers: [ISSUER],
		});
	}
});

it("publishes the metadata Claude and ChatGPT need", async () => {
	const response = await new Browser().fetch("/.well-known/oauth-authorization-server/api/auth");
	expect(response.status).toBe(200);
	expect(await response.json()).toMatchObject({
		issuer: ISSUER,
		client_id_metadata_document_supported: true,
		token_endpoint_auth_methods_supported: expect.arrayContaining(["none"]),
		code_challenge_methods_supported: ["S256"],
		authorization_response_iss_parameter_supported: true,
		registration_endpoint: `${ISSUER}/oauth2/register`,
		grant_types_supported: ["authorization_code", "refresh_token"],
	});
});

it("signs a new user in, creates their company and issues a token for /mcp only", async () => {
	const browser = new Browser();
	const signInPage = await browser.authorize();
	expect(signInPage.pathname).toBe("/sign-in");

	const consentPage = await browser.signIn(person(1), signInPage);
	expect(consentPage.pathname).toBe("/consent");

	const callback = await browser.consent(consentPage);
	expect(callback.origin + callback.pathname).toBe(CLAUDE_CALLBACK);
	expect(callback.searchParams.get("state")).toBe("client-state");
	expect(callback.searchParams.get("iss")).toBe(ISSUER);

	const tokens = await browser.exchange(callback);
	expect(tokens.expires_in).toBe(600);
	const claims = claimsOf(tokens.access_token);
	expect(claims.iss).toBe(ISSUER);
	expect([claims.aud].flat()).toContain(RESOURCE);
	expect(await companiesOf(claims.sub)).toEqual([
		{ id: claims.org_id, name: "User 1's company", role: "admin" },
	]);
	// The role is looked up on every request, so it must never be frozen into the token.
	expect(claims).not.toHaveProperty("role");
});

it("doesn't create a second company on a later sign-in", async () => {
	const first = new Browser();
	const callback = await first.consent(await first.signIn(person(2), await first.authorize()));
	const { sub } = claimsOf((await first.exchange(callback)).access_token);

	const second = new Browser();
	await second.signIn(person(2), await second.authorize());
	expect(await companiesOf(sub)).toHaveLength(1);
});

it("asks someone in two companies to choose, and puts their choice in the token", async () => {
	const first = new Browser();
	const callback = await first.consent(await first.signIn(person(3), await first.authorize()));
	const { sub, org_id: personal } = claimsOf((await first.exchange(callback)).access_token);
	const shop = await addCompany(sub, "Ali Traders", "member");

	const browser = new Browser();
	const choosePage = await browser.signIn(person(3), await browser.authorize());
	expect(choosePage.pathname).toBe("/select-company");
	const html = await (await browser.fetch(choosePage.href)).text();
	expect(html).toContain("Ali Traders");
	expect(html).toContain("User 3&#39;s company");

	const consentPage = await browser.chooseCompany(choosePage, shop);
	expect(consentPage.pathname).toBe("/consent");
	const chosen = claimsOf(
		(await browser.exchange(await browser.consent(consentPage))).access_token,
	);
	expect(chosen.org_id).toBe(shop);
	expect(chosen.org_id).not.toBe(personal);
});

it("refuses a company the user doesn't belong to", async () => {
	const other = new Browser();
	const callback = await other.consent(await other.signIn(person(4), await other.authorize()));
	const { org_id: theirs } = claimsOf((await other.exchange(callback)).access_token);

	const browser = new Browser();
	await browser.signIn(person(5), await browser.authorize());
	const response = await browser.postJson("/api/auth/organization/set-active", {
		organizationId: theirs,
	});
	expect(response.status).toBe(403);
});

it("stops renewing tokens once the user has left the company", async () => {
	const browser = new Browser();
	const callback = await browser.consent(
		await browser.signIn(person(6), await browser.authorize()),
	);
	const tokens = await browser.exchange(callback);
	const renew = (refresh_token: string) =>
		browser.token({ grant_type: "refresh_token", refresh_token, client_id: CLAUDE_CLIENT });

	const renewed = await renew(tokens.refresh_token);
	expect(renewed.status).toBe(200);
	const next = (await renewed.json()) as { refresh_token: string };

	await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ?")
		.bind(claimsOf(tokens.access_token).sub)
		.run();
	const refused = await renew(next.refresh_token);
	expect(refused.status).toBe(400);
	expect(await refused.json()).toMatchObject({ error: "invalid_grant" });
});

it("sends the user back without a code when they deny access", async () => {
	const browser = new Browser();
	const page = await browser.signIn(person(7), await browser.authorize());
	const callback = await browser.consent(page, false);
	expect(callback.searchParams.get("error")).toBe("access_denied");
	expect(callback.searchParams.has("code")).toBe(false);
});

it("shows the app and company on the consent page, escaped and unframeable", async () => {
	const browser = new Browser();
	const page = await browser.signIn(person(8), await browser.authorize());
	const response = await browser.fetch(page.href);
	expect(response.status).toBe(200);
	const html = await response.text();
	expect(html).toContain("Claude &lt;b&gt;test&lt;/b&gt;");
	expect(html).not.toContain("<b>test</b>");
	expect(html).toContain("claude.ai");
	expect(html).toContain("User 8&#39;s company");
	expect(response.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
	expect(response.headers.get("Cache-Control")).toBe("no-store");
});

it("refuses a consent page whose address was tampered with", async () => {
	const browser = new Browser();
	const page = await browser.signIn(person(9), await browser.authorize());
	page.searchParams.set("redirect_uri", "https://evil.example/callback");
	expect((await browser.fetch(page.href)).status).toBe(400);
});

it("refuses a consent sent from another website", async () => {
	const browser = new Browser();
	const page = await browser.signIn(person(10), await browser.authorize());
	const response = await browser.postJson(
		"/api/auth/oauth2/consent",
		{ accept: true, oauth_query: page.search.slice(1) },
		"https://evil.example",
	);
	expect(response.status).toBe(403);
});

it("lets an app without a metadata document register itself, with a limit", async () => {
	const browser = new Browser();
	const redirectUri = "http://localhost:6274/oauth/callback";
	const register = () =>
		browser.postJson("/api/auth/oauth2/register", {
			client_name: "MCP Inspector",
			redirect_uris: [redirectUri],
			token_endpoint_auth_method: "none",
		});
	const response = await register();
	expect(response.status, await response.clone().text()).toBeLessThan(300);
	const { client_id } = (await response.json()) as { client_id: string };

	const page = await browser.signIn(person(11), await browser.authorize(client_id, redirectUri));
	const tokens = await browser.exchange(await browser.consent(page), client_id, redirectUri);
	expect([claimsOf(tokens.access_token).aud].flat()).toContain(RESOURCE);

	const statuses = [];
	for (let i = 0; i < 5; i++) statuses.push((await register()).status);
	expect(statuses).toContain(429);
});

it("never fetches a client document from an unknown site", async () => {
	const browser = new Browser();
	const url = await browser.authorizeUrl("https://evil.example/client.json", CLAUDE_CALLBACK);
	const response = await browser.fetch(url);
	expect(response.status).toBe(400);
	expect(await response.json()).toMatchObject({ error: "invalid_client" });
	expect(outside).not.toHaveBeenCalled();
});

it("only allows the member and admin roles", async () => {
	const browser = new Browser();
	const callback = await browser.consent(
		await browser.signIn(person(12), await browser.authorize()),
	);
	const { org_id } = claimsOf((await browser.exchange(callback)).access_token);
	const invite = (role: string) =>
		browser.postJson("/api/auth/organization/invite-member", {
			email: `${role}@example.com`,
			role,
			organizationId: org_id,
		});
	expect((await invite("member")).status).toBe(200);
	expect((await invite("owner")).status).toBe(400);
});

it("doesn't let users create extra companies themselves", async () => {
	const browser = new Browser();
	await browser.signIn(person(13), await browser.authorize());
	const response = await browser.postJson("/api/auth/organization/create", {
		name: "Extra",
		slug: "extra",
	});
	expect(response.status).toBe(403);
});
