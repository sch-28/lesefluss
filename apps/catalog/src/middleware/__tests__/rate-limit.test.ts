import type { HttpBindings } from "@hono/node-server";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { coversRateLimit, dictRateLimit, epubRateLimit, rateLimit } from "../rate-limit.js";

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["Date"] });
});
afterEach(() => {
	vi.useRealTimers();
});

const LIMITS = [
	["shared", rateLimit, 60],
	["covers", coversRateLimit, 300],
	["dictionary", dictRateLimit, 240],
	["epub", epubRateLimit, 10],
] as const;

describe.each(LIMITS)("the %s limit", (name, limit, perMinute) => {
	const app = new Hono<{ Bindings: HttpBindings }>().use("*", limit).get("/", (c) => c.text("ok"));
	const ask = async (forwardedFor: string | null, socket = "10.0.0.1") => {
		const headers: Record<string, string> = forwardedFor
			? { "x-forwarded-for": forwardedFor, "cf-connecting-ip": forwardedFor.split(",")[0] ?? "" }
			: {};
		const env = { incoming: { socket: { remoteAddress: socket } } };
		return (await app.request("/", { headers }, env)).status;
	};

	it(`holds one address to ${perMinute} a minute however it forges the headers`, async () => {
		for (let i = 0; i < perMinute; i++) {
			expect(await ask(`198.51.${i >> 8}.${i & 255}, 203.0.113.7`), `${name} ${i}`).toBe(200);
		}
		expect(await ask("192.0.2.200, 203.0.113.7")).toBe(429);
		expect(await ask("203.0.113.7, 203.0.113.8")).toBe(200);
	});

	it("counts the socket where no proxy names an address", async () => {
		for (let i = 0; i < perMinute; i++) expect(await ask(null, "192.0.2.1")).toBe(200);
		expect(await ask("not-an-address", "192.0.2.1")).toBe(429);
		expect(await ask(null, "192.0.2.2")).toBe(200);
	});
});
