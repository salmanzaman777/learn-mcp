import { type Auth, companiesOf } from "./auth.ts";
import { isAllowedClientUrl } from "./client-metadata.ts";

export const PAGES = new Set(["/sign-in", "/select-company", "/consent"]);

const SCOPES: Record<string, string> = {
	openid: "Know which account you use here",
	profile: "See your name and picture",
	email: "See your email address",
	offline_access: "Stay connected until you disconnect it",
};

// App and company names are written by other people, so nothing reaches the page unescaped.
const escape = (text: string) =>
	text.replace(
		/[&<>"']/g,
		(c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c,
	);

// Each button calls Better Auth, then goes where it says. The page's own query is the
// authorization request, signed by the server, so it can't be changed along the way.
const SCRIPT = `
const oauth_query = location.search.slice(1);
const post = async (path, body) => {
	const response = await fetch("/api/auth" + path, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(body),
	});
	const reply = await response.json().catch(() => ({}));
	if (!response.ok) throw new Error(reply.error_description || reply.message || "Please try again.");
	return reply;
};
const actions = {
	github: () => post("/sign-in/social", { provider: "github", callbackURL: "/sign-in", oauth_query }),
	company: async () => {
		const organizationId = document.querySelector("input[name=company]:checked").value;
		await post("/organization/set-active", { organizationId });
		return post("/oauth2/continue", { postLogin: true, oauth_query });
	},
	allow: () => post("/oauth2/consent", { accept: true, oauth_query }),
	deny: () => post("/oauth2/consent", { accept: false, oauth_query }),
};
const buttons = document.querySelectorAll("button");
for (const button of buttons) {
	button.addEventListener("click", async () => {
		for (const b of buttons) b.disabled = true;
		try {
			location.assign((await actions[button.dataset.action]()).url);
		} catch (error) {
			document.querySelector("#error").textContent = "That didn't work. " + error.message;
			for (const b of buttons) b.disabled = false;
		}
	});
}`;

const STYLE = `
body { font: 1rem/1.5 system-ui, sans-serif; max-width: 26rem; margin: 10vh auto; padding: 0 1rem; color: #1c2024; background: #fff; }
h1 { font-size: 1.4rem; line-height: 1.3; }
fieldset { border: 1px solid #8b8d98; border-radius: .5rem; }
label { display: block; padding: .5rem 0; }
button { font: inherit; padding: .6rem 1.1rem; margin: 0 .5rem .5rem 0; border-radius: .5rem; border: 1px solid #1c2024; background: #fff; color: #1c2024; cursor: pointer; }
button.main { background: #1c2024; color: #fff; }
button:disabled { opacity: .6; }
.warning { border-left: 4px solid #b3261e; padding-left: .75rem; }
#error { color: #b3261e; }`;

function html(title: string, body: string, status = 200): Response {
	const nonce = crypto.randomUUID();
	return new Response(
		`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}</title>
<style nonce="${nonce}">${STYLE}</style>
</head>
<body>
<main>
<h1>${escape(title)}</h1>
${body}
<p id="error" role="alert"></p>
</main>
<script nonce="${nonce}">${SCRIPT}</script>
</body>
</html>`,
		{
			status,
			headers: {
				"Content-Type": "text/html; charset=utf-8",
				"Cache-Control": "no-store",
				// Only our own script and style run, and no other site can frame the page to trick
				// someone into pressing Allow.
				"Content-Security-Policy": `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
				"Referrer-Policy": "same-origin",
				"X-Content-Type-Options": "nosniff",
			},
		},
	);
}

const startAgain = () =>
	html(
		"Start again from your AI app",
		"<p>This link has expired or is incomplete. Go back to Claude or ChatGPT and connect Stockroom Sales again.</p>",
		400,
	);

export async function renderPage(auth: Auth, db: D1Database, request: Request): Promise<Response> {
	const { pathname, search, searchParams } = new URL(request.url);

	// Checks the query's signature and expiry too, so a made-up link shows nothing.
	const client = await auth.api
		.getOAuthClientPublicPrelogin({
			body: { client_id: searchParams.get("client_id") ?? "", oauth_query: search.slice(1) },
		})
		.catch(() => null);
	if (!client) {
		return startAgain();
	}
	// A CIMD client ID is a page on claude.ai or chatgpt.com, so its name can be trusted. An app that
	// registered itself can claim any name, "Claude" included, so never present that name as fact.
	const verified = isAllowedClientUrl(client.client_id);
	const app = verified ? client.client_name || "An app" : "An unverified app";
	const warning = verified
		? ""
		: `<p class="warning">This app calls itself “${escape(client.client_name || "no name")}”, but we can't confirm who made it. Continue only if you set it up yourself.</p>`;

	if (pathname === "/sign-in") {
		return html(
			"Sign in to Stockroom Sales",
			`<p><strong>${escape(app)}</strong> wants to connect to your company's sales.</p>
${warning}
<button class="main" data-action="github">Continue with GitHub</button>`,
		);
	}

	const session = await auth.api.getSession({ headers: request.headers });
	if (!session) {
		return startAgain();
	}
	const companies = await companiesOf(db, session.user.id);
	const active = session.session.activeOrganizationId;

	if (pathname === "/select-company") {
		const choices = companies.map(
			({ id, name }) =>
				`<label><input type="radio" name="company" value="${escape(id)}"${id === active ? " checked" : ""}> ${escape(name)}</label>`,
		);
		return html(
			"Choose a company",
			`<p><strong>${escape(app)}</strong> will only see the sales of the company you choose.</p>
<fieldset><legend>Your companies</legend>${choices.join("")}</fieldset>
<p><button class="main" data-action="company">Continue</button></p>`,
		);
	}

	const company = companies.find(({ id }) => id === active);
	const returnTo = searchParams.get("redirect_uri") ?? "";
	if (!company || !URL.canParse(returnTo)) {
		return startAgain();
	}
	const scopes = (searchParams.get("scope") ?? "").split(" ").filter((scope) => scope in SCOPES);
	return html(
		`Allow ${verified ? app : "an unverified app"} to read your company's sales?`,
		`${warning}<p>Signed in as <strong>${escape(session.user.email)}</strong> in <strong>${escape(company.name)}</strong>.</p>
<p>It will be able to:</p>
<ul><li>Read your company's sales, with its customers' names and cities</li><li>See the names and emails of the people in your company, if you are an admin</li>${scopes.map((scope) => `<li>${SCOPES[scope]}</li>`).join("")}</ul>
<p>You will return to <strong>${escape(new URL(returnTo).host)}</strong>. Only allow this if you started it.</p>
<button class="main" data-action="allow">Allow</button><button data-action="deny">Deny</button>`,
	);
}
