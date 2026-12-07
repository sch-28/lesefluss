// @vitest-environment node
import { SYNC_CAPABILITIES_HEADER, SYNC_HAVE_REVS_HEADER } from "@lesefluss/core";
import { describe, expect, it, vi } from "vitest";

const { request } = vi.hoisted(() => ({ request: { current: new Request("https://x.test") } }));
vi.mock("@tanstack/react-start/server", () => ({ getRequest: () => request.current }));

const { cors } = await import("./cors-middleware");

type Server = (ctx: { next: () => Promise<never> }) => Promise<unknown>;
const server = (cors as unknown as { options: { server: Server } }).options.server;

async function preflight(): Promise<Response> {
	request.current = new Request("https://lesefluss.test/api/sync", {
		method: "OPTIONS",
		headers: { origin: "capacitor://localhost" },
	});
	try {
		await server({ next: () => Promise.reject(new Error("preflight ran the route")) });
	} catch (thrown) {
		if (thrown instanceof Response) return thrown;
		throw thrown;
	}
	throw new Error("preflight was not answered");
}

describe("the CORS preflight", () => {
	it("lets the app send the sync headers that say what it reads and holds", async () => {
		const res = await preflight();
		expect(res.status).toBe(204);
		const allowed = (res.headers.get("Access-Control-Allow-Headers") ?? "")
			.split(",")
			.map((h) => h.trim().toLowerCase());
		expect(allowed).toEqual(
			expect.arrayContaining(
				["X-Sync-Have", SYNC_HAVE_REVS_HEADER, SYNC_CAPABILITIES_HEADER].map((h) =>
					h.toLowerCase(),
				),
			),
		);
	});
});
