import { afterEach, expect, it, vi } from "vite-plus/test";
import { fetchClientMetadata, isAllowedClientUrl } from "../src/client-metadata.ts";

const DOCUMENT = "https://claude.ai/oauth/client.json";

afterEach(() => vi.restoreAllMocks());

function reply(status: number, headers: HeadersInit = {}) {
	return vi
		.spyOn(globalThis, "fetch")
		.mockImplementation(async () => new Response(null, { status, headers }));
}

it.each([301, 302, 303, 307, 308])("refuses a %i redirect", async (status) => {
	reply(status, { Location: "https://claude.ai/elsewhere" });
	await expect(fetchClientMetadata(DOCUMENT)).rejects.toThrow("redirect");
});

it("lets 304 Not Modified through and forwards the validator", async () => {
	const fetched = reply(304);
	const response = await fetchClientMetadata(DOCUMENT, { headers: { "If-None-Match": '"v1"' } });
	expect(response.status).toBe(304);
	const sent = new Request(...(fetched.mock.calls[0] as ConstructorParameters<typeof Request>));
	expect(sent.headers.get("If-None-Match")).toBe('"v1"');
	expect(sent.redirect).toBe("manual");
});

it.each([
	"https://evil.example/client.json",
	"http://claude.ai/client.json",
	"https://claude.ai.evil.example/client.json",
	"https://claude.ai:8443/client.json",
	"https://127.0.0.1/client.json",
	"not a url",
])("never contacts %s", async (url) => {
	const fetched = reply(200);
	expect(isAllowedClientUrl(url)).toBe(false);
	await expect(fetchClientMetadata(url)).rejects.toThrow();
	expect(fetched).not.toHaveBeenCalled();
});

it("allows Claude and ChatGPT", () => {
	expect(isAllowedClientUrl(DOCUMENT)).toBe(true);
	expect(isAllowedClientUrl("https://chatgpt.com/oauth/client.json")).toBe(true);
});
