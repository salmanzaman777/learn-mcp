import { requireMcpAuth } from "@better-auth/mcp";
import type { AuthInfo } from "@modelcontextprotocol/server";
import type { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";
import { type AuthEnv, createAuth } from "./auth.ts";

// Who is calling, for which company, and what they may do there right now.
const Identity = z.object({
	userId: z.string().min(1),
	orgId: z.string().min(1),
	role: z.enum(["admin", "member"]),
});
export type Identity = z.infer<typeof Identity>;

// Lets a request reach the MCP server only with a valid token from a current company member.
export function serveMcp(
	handler: Pick<ReturnType<typeof createMcpHandler>, "fetch">,
	request: Request,
	env: AuthEnv,
): Promise<Response> {
	const resource = `${env.BETTER_AUTH_URL}/mcp`;
	// Checks the token's signature, issuer, audience and expiry. Without a valid token it answers
	// 401 and points to the discovery metadata, which is how Claude knows to start a sign-in.
	const guarded = requireMcpAuth(
		createAuth(env),
		async (verifiedRequest, claims) => {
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
		},
		{ resource },
	);
	return guarded(request);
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
