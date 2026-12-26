import { Buffer } from "node:buffer";
import { env, exports } from "cloudflare:workers";
import { expect, vi } from "vite-plus/test";
import { z } from "zod";

// Drives the real Worker through a whole sign-in, as Claude and a browser would.
// Only the servers we don't own (GitHub and claude.ai) are faked.

export const BASE: string = env.BETTER_AUTH_URL;
export const RESOURCE = `${BASE}/mcp`;
export const CLAUDE_CLIENT = "https://claude.ai/oauth/client.json";
export const CLAUDE_CALLBACK = "https://claude.ai/api/mcp/auth_callback";
const VERIFIER = "a-pkce-verifier-that-is-at-least-43-characters-long";

export type GitHubUser = { id: number; login: string; name: string; email: string };

let gitHubUser: GitHubUser;

export function fakeOutsideWorld() {
	return vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
		const { url } = new Request(input, init);
		switch (url) {
			case "https://github.com/login/oauth/access_token":
				return Response.json({ access_token: "gh-token", token_type: "bearer", scope: "" });
			case "https://api.github.com/user":
				return Response.json(gitHubUser);
			case "https://api.github.com/user/emails":
				return Response.json([{ email: gitHubUser.email, primary: true, verified: true }]);
			case CLAUDE_CLIENT:
				return Response.json({
					client_id: CLAUDE_CLIENT,
					client_name: "Claude <b>test</b>",
					redirect_uris: [CLAUDE_CALLBACK],
					grant_types: ["authorization_code", "refresh_token"],
					response_types: ["code"],
					token_endpoint_auth_method: "none",
				});
			default:
				throw new Error(`Unexpected outside request: ${url}`);
		}
	});
}

const Next = z.object({ url: z.string() });

export class Browser {
	private cookies = new Map<string, string>();
	// One address per browser, so one test's requests don't use up another's rate limit.
	private ip = `10.0.${Math.floor(Math.random() * 256)}.${Math.floor(Math.random() * 256)}`;

	async fetch(url: string, init: RequestInit = {}): Promise<Response> {
		const headers = new Headers(init.headers);
		headers.set("cf-connecting-ip", this.ip);
		headers.set("cookie", [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; "));
		const response = await exports.default.fetch(new URL(url, BASE).href, {
			...init,
			headers,
			redirect: "manual",
		});
		for (const cookie of response.headers.getSetCookie()) {
			const [pair] = cookie.split(";");
			const split = pair.indexOf("=");
			this.cookies.set(pair.slice(0, split), pair.slice(split + 1));
		}
		return response;
	}

	postJson(path: string, body: object, origin = BASE): Promise<Response> {
		return this.fetch(path, {
			method: "POST",
			headers: { "Content-Type": "application/json", Origin: origin },
			body: JSON.stringify(body),
		});
	}

	// Follows one redirect and returns where it leads.
	async redirect(url: string): Promise<URL> {
		const response = await this.fetch(url, { headers: { Accept: "text/html" } });
		expect(response.status, await response.clone().text()).toBe(302);
		return new URL(response.headers.get("Location") ?? "", BASE);
	}

	async authorizeUrl(clientId: string, redirectUri: string): Promise<string> {
		const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(VERIFIER));
		const query = new URLSearchParams({
			response_type: "code",
			client_id: clientId,
			redirect_uri: redirectUri,
			state: "client-state",
			code_challenge: Buffer.from(digest).toString("base64url"),
			code_challenge_method: "S256",
			resource: RESOURCE,
		});
		return `/api/auth/oauth2/authorize?${query}`;
	}

	async authorize(clientId = CLAUDE_CLIENT, redirectUri = CLAUDE_CALLBACK): Promise<URL> {
		return this.redirect(await this.authorizeUrl(clientId, redirectUri));
	}

	// Presses "Continue with GitHub" on the sign-in page and returns the page that follows.
	async signIn(user: GitHubUser, page: URL): Promise<URL> {
		gitHubUser = user;
		const started = await this.postJson("/api/auth/sign-in/social", {
			provider: "github",
			callbackURL: "/sign-in",
			oauth_query: page.search.slice(1),
		});
		const gitHub = new URL(Next.parse(await started.json()).url);
		expect(gitHub.origin).toBe("https://github.com");
		const state = gitHub.searchParams.get("state") ?? "";
		return this.redirect(`/api/auth/callback/github?code=gh-code&state=${state}`);
	}

	async chooseCompany(page: URL, organizationId: string): Promise<URL> {
		const chosen = await this.postJson("/api/auth/organization/set-active", { organizationId });
		expect(chosen.status, await chosen.clone().text()).toBe(200);
		const next = await this.postJson("/api/auth/oauth2/continue", {
			postLogin: true,
			oauth_query: page.search.slice(1),
		});
		return new URL(Next.parse(await next.json()).url, BASE);
	}

	// Presses Allow or Deny on the consent page and returns the address of the AI app.
	async consent(page: URL, accept = true): Promise<URL> {
		const response = await this.postJson("/api/auth/oauth2/consent", {
			accept,
			oauth_query: page.search.slice(1),
		});
		expect(response.status, await response.clone().text()).toBe(200);
		return new URL(Next.parse(await response.json()).url, BASE);
	}

	// Sent by the AI app, not the browser, so it carries no cookies.
	async token(params: Record<string, string>): Promise<Response> {
		return exports.default.fetch(BASE + "/api/auth/oauth2/token", {
			method: "POST",
			headers: {
				"Content-Type": "application/x-www-form-urlencoded",
				"cf-connecting-ip": this.ip,
			},
			body: new URLSearchParams({ resource: RESOURCE, ...params }),
		});
	}

	async exchange(callback: URL, clientId = CLAUDE_CLIENT, redirectUri = CLAUDE_CALLBACK) {
		const response = await this.token({
			grant_type: "authorization_code",
			code: callback.searchParams.get("code") ?? "",
			client_id: clientId,
			redirect_uri: redirectUri,
			code_verifier: VERIFIER,
		});
		expect(response.status, await response.clone().text()).toBe(200);
		return z
			.object({ access_token: z.string(), refresh_token: z.string(), expires_in: z.number() })
			.parse(await response.json());
	}
}

// The whole sign-in in one call: returns the token an AI app would send to /mcp.
export async function connect(user: GitHubUser): Promise<string> {
	const outside = fakeOutsideWorld();
	try {
		const browser = new Browser();
		const consentPage = await browser.signIn(user, await browser.authorize());
		return (await browser.exchange(await browser.consent(consentPage))).access_token;
	} finally {
		outside.mockRestore();
	}
}

const Claims = z.looseObject({
	iss: z.string(),
	sub: z.string(),
	aud: z.union([z.string(), z.array(z.string())]),
	org_id: z.string(),
});

// Reads a token's claims without checking its signature.
export function claimsOf(token: string): z.infer<typeof Claims> {
	return Claims.parse(JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString()));
}

export async function addCompany(userId: string, name: string, role: string): Promise<string> {
	const id = crypto.randomUUID();
	const now = new Date().toISOString();
	await env.AUTH_DB.batch([
		env.AUTH_DB.prepare(
			"INSERT INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)",
		).bind(id, name, id, now),
		env.AUTH_DB.prepare(
			"INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)",
		).bind(crypto.randomUUID(), id, userId, role, now),
	]);
	return id;
}
