import { requireMcpAuth } from "@better-auth/mcp";
import type { AuthInfo } from "@modelcontextprotocol/server";
import type { createMcpHandler } from "agents/mcp/server";
import { requestToResourceInput, verifyAccessTokenRequest } from "better-auth/oauth2";
import { z } from "zod";
import { type AuthEnv, createAuth } from "./auth.ts";

// Who is calling, for which company, and what they may do there right now.
const Identity = z.object({
	userId: z.string().min(1),
	orgId: z.string().min(1),
	role: z.enum(["admin", "member"]),
});
export type Identity = z.infer<typeof Identity>;

type Claims = Awaited<ReturnType<typeof verifyAccessTokenRequest>>;

// Checks an ordinary token with the same library function requireMcpAuth uses, but without building
// the whole sign-in server first, which took most of the CPU time of a call. It can only say yes:
// for anything else it returns null, and the full check decides and writes the refusal.
async function quickCheck(request: Request, env: AuthEnv, resource: string) {
	if (!request.headers.get("Authorization")?.startsWith("Bearer ")) return null;
	try {
		return await verifyAccessTokenRequest(requestToResourceInput(request), {
			verifyOptions: {
				issuer: `${env.BETTER_AUTH_URL}/api/auth`,
				audience: resource,
				requiredClaims: ["azp"],
			},
			// Our own public keys. Read every time, not remembered, so a removed key stops working.
			jwksFetch: async () => {
				const { results } = await env.AUTH_DB.prepare(
					"SELECT id, publicKey FROM jwks WHERE expiresAt IS NULL",
				).all<{ id: string; publicKey: string }>();
				return { keys: results.map((key) => ({ ...JSON.parse(key.publicKey), kid: key.id })) };
			},
		});
	} catch {
		return null;
	}
}

// Lets a request reach the MCP server only with a valid token from a current company member.
export async function serveMcp(
	handler: Pick<ReturnType<typeof createMcpHandler>, "fetch">,
	request: Request,
	env: AuthEnv,
): Promise<Response> {
	const resource = `${env.BETTER_AUTH_URL}/mcp`;
	const serve = async (verifiedRequest: Request, claims: Claims) => {
		// The user and company come from the token. The role is read from the database every time,
		// so a demotion or removal counts from the next call, not when the token runs out.
		const member = await env.AUTH_DB.prepare(
			"SELECT role FROM member WHERE userId = ? AND organizationId = ?",
		)
			.bind(claims.sub ?? null, claims.org_id ?? null)
			.first<{ role: string }>();
		const identity = Identity.safeParse({
			userId: claims.sub,
			orgId: claims.org_id,
			role: member?.role,
		});
		if (!identity.success) return notAMember(env);

		const authInfo: AuthInfo = {
			// Left empty on purpose: tools need to know who is calling, never the token itself.
			token: "",
			clientId: String(claims.azp),
			scopes: typeof claims.scope === "string" ? claims.scope.split(" ") : [],
			extra: { identity: identity.data },
		};
		return handler.fetch(verifiedRequest, { authInfo });
	};

	const claims = await quickCheck(request, env, resource);
	if (claims) return serve(request, claims);
	// Checks the token's signature, issuer, audience and expiry. Without a valid token it answers
	// 401 and points to the discovery metadata, which is how Claude knows to start a sign-in.
	return requireMcpAuth(createAuth(env), serve, { resource })(request);
}

// For the MCP server: the identity serveMcp verified. Throws rather than run without one.
export function identityOf(authInfo: AuthInfo | undefined): Identity {
	return Identity.parse(authInfo?.extra?.identity);
}

// The token is genuine, but this person has no role in the company any more. A 401 makes the
// app ask them to connect again, where they can choose a company they do belong to.
function notAMember(env: AuthEnv): Response {
	const description = "You are not a member of this company. Connect again to choose one.";
	const metadata = `${env.BETTER_AUTH_URL}/.well-known/oauth-protected-resource/mcp`;
	return Response.json(
		{ jsonrpc: "2.0", error: { code: -32000, message: description }, id: null },
		{
			status: 401,
			headers: {
				"WWW-Authenticate": `Bearer error="invalid_token", error_description="${description}", resource_metadata="${metadata}"`,
			},
		},
	);
}
