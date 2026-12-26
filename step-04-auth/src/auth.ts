import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { APIError, betterAuth } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { fetchClientMetadata, isAllowedClientUrl } from "./client-metadata.ts";

export type AuthEnv = Pick<
	Env,
	"AUTH_DB" | "BETTER_AUTH_SECRET" | "GITHUB_CLIENT_ID" | "GITHUB_CLIENT_SECRET"
> & { BETTER_AUTH_URL: string };

export type Company = { id: string; name: string };

// The companies a user belongs to right now, oldest membership first.
export async function companiesOf(db: D1Database, userId: string): Promise<Company[]> {
	const { results } = await db
		.prepare(
			"SELECT o.id, o.name FROM member m JOIN organization o ON o.id = m.organizationId WHERE m.userId = ? ORDER BY m.createdAt",
		)
		.bind(userId)
		.all<Company>();
	return results;
}

function requireKnownRole(role: string) {
	// The plugin always keeps its built-in "owner" role; this server uses only these two.
	if (role !== "admin" && role !== "member") {
		throw new APIError("BAD_REQUEST", { message: "The role must be admin or member." });
	}
}

// Built once per request, not once per Worker: D1 calls belong to the request that made them,
// so an instance shared between requests can hang the later ones.
export function createAuth(env: AuthEnv) {
	// Stop here rather than run with a missing or guessable signing secret.
	if (!env.BETTER_AUTH_SECRET || !env.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET) {
		throw new Error("Set BETTER_AUTH_SECRET, GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET.");
	}
	if (env.BETTER_AUTH_SECRET.length < 32) {
		throw new Error("BETTER_AUTH_SECRET must be at least 32 random characters.");
	}
	const db = env.AUTH_DB;

	// The company chosen for this connection, or an error if the user is no longer in it.
	async function requireMembership(userId: string, companyId: unknown): Promise<string> {
		const company = (await companiesOf(db, userId)).find(({ id }) => id === companyId);
		if (!company) {
			throw new APIError("BAD_REQUEST", {
				error: "invalid_grant",
				error_description: "You are not a member of this company. Connect again to choose one.",
			});
		}
		return company.id;
	}

	const auth = betterAuth({
		appName: "Stockroom Notes",
		// Our public address. Better Auth's routes live under /api/auth, so the issuer is
		// `${baseURL}/api/auth`. Requests from any other website's pages are refused.
		baseURL: env.BETTER_AUTH_URL,
		// Signs cookies and encrypts the private token-signing keys stored in D1.
		secret: env.BETTER_AUTH_SECRET,
		database: db,
		// GitHub is the only way in: no passwords to store, leak or hash.
		socialProviders: {
			github: { clientId: env.GITHUB_CLIENT_ID, clientSecret: env.GITHUB_CLIENT_SECRET },
		},
		// GitHub's own token is saved with the account, so encrypt it.
		account: { encryptOAuthTokens: true },
		// Counted in D1, because each copy of a Worker has its own memory. Registration by unknown
		// apps gets the plugin's strict default: 5 a minute per address.
		rateLimit: { enabled: true, storage: "database" },
		// Cloudflare sets this header itself, so a caller can't fake their address to dodge limits.
		advanced: { ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] } },
		// Two routes this server doesn't need. /token is a second way to get a token, but ours come
		// only from OAuth. /oauth2/create-client would let any signed-in user register apps without
		// the strict limit on /oauth2/register.
		disabledPaths: ["/token", "/oauth2/create-client"],
		databaseHooks: {
			session: {
				create: {
					// Every session starts in a company. A user without one gets a personal company here
					// rather than when the account is created, so a failed first try is repaired by the next.
					before: async (session) => {
						const [existing] = await companiesOf(db, session.userId);
						const activeOrganizationId =
							existing?.id ?? (await createPersonalCompany(session.userId));
						return { data: { ...session, activeOrganizationId } };
					},
				},
			},
		},
		plugins: [
			// Signs access tokens and publishes the public keys at /api/auth/jwks.
			// The header option stops it adding a token to ordinary session replies.
			jwt({ disableSettingJwtHeader: true }),
			organization({
				// Whoever a company is created for becomes its admin (the default would be "owner").
				creatorRole: "admin",
				// Users can't create companies themselves; this server creates the personal one.
				allowUserToCreateOrganization: false,
				organizationHooks: {
					beforeCreateInvitation: async ({ invitation }) => requireKnownRole(invitation.role),
					beforeUpdateMemberRole: async ({ newRole }) => requireKnownRole(newRole),
				},
			}),
			// The OAuth server itself, plus the discovery metadata for /mcp.
			mcp({
				// The one address tokens are valid for (their audience).
				resource: `${env.BETTER_AUTH_URL}/mcp`,
				loginPage: "/sign-in",
				consentPage: "/consent",
				// openid, profile and email say who the user is; offline_access gives a refresh token.
				scopes: ["openid", "profile", "email", "offline_access"],
				// People signing in, and renewing that. No machine-to-machine access.
				grantTypes: ["authorization_code", "refresh_token"],
				// Short, because an issued token can't be recalled. The app renews it quietly.
				accessTokenExpiresIn: 600,
				// Dynamic Client Registration: the fallback for apps without a CIMD document. Such apps
				// have no account here yet, so registration has to work without signing in.
				allowDynamicClientRegistration: true,
				allowUnauthenticatedClientRegistration: true,
				// Lets desktop tools that return to http://localhost register without extra settings.
				clientRegistrationDefaultApplicationType: "infer",
				// Lets our sign-in page show the app's name, given a query this server signed.
				allowPublicClientPrelogin: true,
				// We build an instance per request, so don't re-check the resource table every time.
				resourceSeedScope: "process",
				postLogin: {
					page: "/select-company",
					// Only people in several companies need to choose. isContinuation means they just did.
					shouldRedirect: async ({ user, isContinuation }) =>
						!isContinuation && (await companiesOf(db, user.id)).length > 1,
					// Ties the consent, and every token that comes from it, to the chosen company.
					consentReferenceId: ({ user, session }) =>
						requireMembership(user.id, session.activeOrganizationId),
				},
				// Runs for every token, renewals included, so leaving a company ends access within
				// minutes. The role is left out on purpose: it is looked up on each request.
				customAccessTokenClaims: async ({ user, referenceId }) => ({
					org_id: await requireMembership(user?.id ?? "", referenceId),
				}),
			}),
			// Client ID Metadata Documents: the preferred way for Claude and ChatGPT to identify themselves.
			cimd({
				fetchClientMetadataResource: fetchClientMetadata,
				isMetadataDocumentUrlAllowed: isAllowedClientUrl,
				// Apply the rules of the MCP version we follow.
				metadataProfile: "mcp-2026-07-28",
			}),
		],
	});

	async function createPersonalCompany(userId: string): Promise<string> {
		const user = await (await auth.$context).internalAdapter.findUserById(userId);
		const company = await auth.api.createOrganization({
			body: {
				name: `${user?.name || "My"}'s company`,
				slug: `personal-${crypto.randomUUID()}`,
				userId,
			},
		});
		return company.id;
	}

	return auth;
}

export type Auth = ReturnType<typeof createAuth>;
