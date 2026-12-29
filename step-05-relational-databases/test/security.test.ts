import { env, exports } from "cloudflare:workers";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { createAuth } from "../src/auth.ts";
import {
	BASE,
	Browser,
	CLAUDE_CALLBACK,
	CLAUDE_CLIENT,
	claimsOf,
	fakeOutsideWorld,
	RESOURCE,
} from "./oauth.ts";

let outside: ReturnType<typeof fakeOutsideWorld>;
beforeEach(() => {
	outside = fakeOutsideWorld();
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

const person = (id: number) => ({
	id: 4000 + id,
	login: `sec${id}`,
	name: `Person ${id}`,
	email: `sec${id}@example.com`,
});

async function signedIn(id: number) {
	const browser = new Browser();
	const callback = await browser.consent(
		await browser.signIn(person(id), await browser.authorize()),
	);
	return { browser, callback };
}

function listTools(token: string, headers: Record<string, string> = {}) {
	return exports.default.fetch(RESOURCE, {
		method: "POST",
		headers: {
			Host: new URL(BASE).host,
			"Content-Type": "application/json",
			Accept: "application/json, text/event-stream",
			Authorization: `Bearer ${token}`,
			...headers,
		},
		body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
	});
}

const base64url = (value: object) =>
	btoa(JSON.stringify(value)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");

// --- Tokens ---

it("refuses an unsigned token and an ID token on /mcp", async () => {
	const { browser, callback } = await signedIn(1);
	const response = await browser.token({
		grant_type: "authorization_code",
		code: callback.searchParams.get("code") ?? "",
		client_id: CLAUDE_CLIENT,
		redirect_uri: CLAUDE_CALLBACK,
		code_verifier: "a-pkce-verifier-that-is-at-least-43-characters-long",
	});
	const tokens = (await response.json()) as { access_token: string; id_token: string };
	expect((await listTools(tokens.access_token)).status).toBe(200);

	const unsigned = `${base64url({ alg: "none", typ: "at+jwt" })}.${base64url(claimsOf(tokens.access_token))}.`;
	expect((await listTools(unsigned)).status).toBe(401);
	expect(tokens.id_token).toBeTruthy();
	expect((await listTools(tokens.id_token)).status).toBe(401);
});

it("ends the session when an old refresh token turns up later", async () => {
	const { browser, callback } = await signedIn(2);
	const first = await browser.exchange(callback);
	const renew = (refresh_token: string) =>
		browser.token({ grant_type: "refresh_token", refresh_token, client_id: CLAUDE_CLIENT });
	const second = (await (await renew(first.refresh_token)).json()) as { refresh_token: string };

	vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 5 * 60 * 1000 });
	expect((await renew(first.refresh_token)).status).toBe(400);
	// Either copy could be the stolen one, so the newer token stops working too.
	expect((await renew(second.refresh_token)).status).toBe(400);
});

// --- Redirect URIs ---

it.each([
	"https://evil.example/callback",
	"https://claude.ai/other",
	`${CLAUDE_CALLBACK}/extra`,
	`${CLAUDE_CALLBACK}?next=https://evil.example`,
])("never sends a code to %s, which Claude didn't list", async (redirectUri) => {
	const browser = new Browser();
	const response = await browser.fetch(await browser.authorizeUrl(CLAUDE_CLIENT, redirectUri));
	const location = new URL(response.headers.get("Location") ?? "", BASE);
	expect(location.origin).toBe(BASE);
	expect(location.searchParams.get("error")).toBe("invalid_redirect");
});

it("requires PKCE with S256", async () => {
	const browser = new Browser();
	const url = new URL(await browser.authorizeUrl(CLAUDE_CLIENT, CLAUDE_CALLBACK), BASE);
	url.searchParams.set("code_challenge_method", "plain");
	expect((await browser.redirect(url.href)).searchParams.get("error")).toBe("invalid_request");
	url.searchParams.delete("code_challenge");
	url.searchParams.delete("code_challenge_method");
	expect((await browser.redirect(url.href)).searchParams.get("error")).toBe("invalid_request");
});

it("won't return from GitHub to another website", async () => {
	const response = await new Browser().postJson("/api/auth/sign-in/social", {
		provider: "github",
		callbackURL: "https://evil.example/",
	});
	expect(response.status).toBe(403);
});

it.each(["javascript:alert(1)", "http://evil.example/callback"])(
	"won't register an app that returns to %s",
	async (redirectUri) => {
		const response = await new Browser().postJson("/api/auth/oauth2/register", {
			client_name: "App",
			redirect_uris: [redirectUri],
			token_endpoint_auth_method: "none",
		});
		expect(response.status).toBe(400);
	},
);

it("warns when a self-registered app calls itself Claude, but not for the real one", async () => {
	const redirectUri = "https://evil.example/callback";
	const browser = new Browser();
	const registered = await browser.postJson("/api/auth/oauth2/register", {
		client_name: "Claude",
		redirect_uris: [redirectUri],
		token_endpoint_auth_method: "none",
	});
	const { client_id } = (await registered.json()) as { client_id: string };

	const signInPage = await browser.authorize(client_id, redirectUri);
	const consentPage = await browser.signIn(person(3), signInPage);
	for (const page of [signInPage, consentPage]) {
		const html = await (await browser.fetch(page.href)).text();
		expect(html).toContain("can't confirm who made it");
		expect(html).not.toContain("Allow Claude");
		expect(html).not.toContain("<strong>Claude</strong> wants");
	}

	const real = new Browser();
	const realPage = await real.authorize();
	expect(await (await real.fetch(realPage.href)).text()).not.toContain("can't confirm");
});

it("doesn't offer signed-in users a second, unlimited way to register apps", async () => {
	const { browser } = await signedIn(4);
	const response = await browser.postJson("/api/auth/oauth2/create-client", {
		redirect_uris: ["https://evil.example/callback"],
	});
	expect(response.status).toBe(404);
});

// --- Secrets ---

it("won't start with a short signing secret, and doesn't print it", () => {
	const start = () => createAuth({ ...env, BETTER_AUTH_SECRET: "short-secret" });
	expect(start).toThrow("BETTER_AUTH_SECRET");
	expect(start).not.toThrow("short-secret");
});

it("stores GitHub and refresh tokens unreadable", async () => {
	const { browser, callback } = await signedIn(5);
	const { refresh_token } = await browser.exchange(callback);
	const dump = JSON.stringify([
		(await env.AUTH_DB.prepare("SELECT * FROM account").all()).results,
		(await env.AUTH_DB.prepare("SELECT * FROM oauthRefreshToken").all()).results,
	]);
	expect(dump).not.toContain("gh-token");
	expect(dump).not.toContain(refresh_token);
});

it("refuses plain HTTP, where a token could be read on the way", async () => {
	for (const path of ["/mcp", "/sign-in", "/.well-known/oauth-protected-resource/mcp"]) {
		const response = await exports.default.fetch(BASE.replace("https:", "http:") + path);
		expect(response.status).toBe(403);
	}
});

// --- CORS ---

it("doesn't invite other websites' scripts to use the server", async () => {
	const { browser, callback } = await signedIn(6);
	const { access_token } = await browser.exchange(callback);
	const responses = [
		await listTools(access_token),
		await listTools(access_token, { Origin: "https://evil.example" }),
		await exports.default.fetch(RESOURCE, {
			method: "OPTIONS",
			headers: { Origin: "https://evil.example", "Access-Control-Request-Method": "POST" },
		}),
		await browser.fetch("/api/auth/get-session", { headers: { Origin: "https://evil.example" } }),
	];
	expect(responses.map(({ status }) => status).slice(0, 3)).toEqual([200, 403, 401]);
	for (const response of responses) {
		expect(response.headers.get("Access-Control-Allow-Origin")).toBeNull();
	}
});

// --- Client ID Metadata Documents ---

it("keeps using a cached document when claude.ai answers 304", async () => {
	const normal = outside.getMockImplementation();
	const sent: (string | null)[] = [];
	outside.mockImplementation(async (input, init) => {
		const request = new Request(input, init);
		if (request.url !== CLAUDE_CLIENT || !normal) throw new Error(`Unexpected: ${request.url}`);
		sent.push(request.headers.get("If-None-Match"));
		if (sent.at(-1) === '"v1"') return new Response(null, { status: 304 });
		const document = await normal(input, init);
		return new Response(document.body, {
			headers: { "Content-Type": "application/json", ETag: '"v1"' },
		});
	});
	// One instance for both requests, because the plugin keeps its copy in memory.
	const auth = createAuth(env);
	const url = BASE + (await new Browser().authorizeUrl(CLAUDE_CLIENT, CLAUDE_CALLBACK));
	const authorize = () =>
		auth.handler(new Request(url, { headers: { "cf-connecting-ip": "10.9.9.9" } }));

	expect((await authorize()).headers.get("Location")).toContain("/sign-in");
	vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 2 * 24 * 60 * 60 * 1000 });
	expect((await authorize()).headers.get("Location")).toContain("/sign-in");
	expect(sent).toEqual([null, '"v1"']);
});
