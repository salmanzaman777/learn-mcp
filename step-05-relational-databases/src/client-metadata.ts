// Claude and ChatGPT identify themselves with a Client ID Metadata Document (CIMD): their client ID
// is a URL, and the page at that URL describes the app. This file fetches those pages.
//
// Better Auth's own fetcher needs Node's DNS and sockets, which Workers don't have, so it can't be
// used here. It exists to stop someone making our server fetch a private address. A short list of
// known hosts gives us the same protection.
// ponytail: only these two apps can use CIMD. Others can still register themselves (DCR).
// Add an origin here when a client needs it.
const ALLOWED_ORIGINS = new Set(["https://claude.ai", "https://chatgpt.com"]);

const REDIRECTS = new Set([301, 302, 303, 307, 308]);

export function isAllowedClientUrl(url: string): boolean {
	return URL.canParse(url) && ALLOWED_ORIGINS.has(new URL(url).origin);
}

export async function fetchClientMetadata(
	input: RequestInfo | URL,
	init?: RequestInit,
): Promise<Response> {
	const request = new Request(input, init);
	if (!isAllowedClientUrl(request.url)) {
		throw new TypeError(`Client metadata host is not allowed: ${new URL(request.url).host}`);
	}
	const response = await fetch(request, { redirect: "manual" });
	// A redirect could lead off the allowed list. 304 isn't one: it means "your copy is current".
	if (REDIRECTS.has(response.status)) {
		throw new TypeError("Client metadata must not redirect");
	}
	return response;
}
