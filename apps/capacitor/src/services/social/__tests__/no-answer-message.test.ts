import { describe, expect, it, vi } from "vitest";

const network = vi.hoisted(() => ({ isOnline: true }));
vi.mock("../../../utils/reconnect", () => ({ isOnlineNow: () => network.isOnline }));

const { AuthedFetchError } = await import("../../authed-fetch");
const { addByHandleErrorMessage, socialErrorMessage } = await import("../friends");
const { shareFailureMessage } = await import("../shares");

const corsRefused = new TypeError("Failed to fetch");

describe("a social call that got no answer (LESE-422)", () => {
	it("says Lesefluss couldn't be reached while the device is online", () => {
		network.isOnline = true;
		for (const message of [
			addByHandleErrorMessage(corsRefused),
			socialErrorMessage(corsRefused),
			shareFailureMessage(corsRefused),
		]) {
			expect(message).toBe("Couldn't reach Lesefluss. Try again later.");
		}
	});

	it("says the device is offline only when it is", () => {
		network.isOnline = false;
		expect(addByHandleErrorMessage(corsRefused)).toBe(
			"You're offline. Check your connection and try again.",
		);
	});

	it("reads a 404 without a reason, from a server without the route, as unreachable", () => {
		network.isOnline = true;
		expect(addByHandleErrorMessage(new AuthedFetchError(404, "Not Found", null))).toBe(
			"Couldn't reach Lesefluss. Try again later.",
		);
		expect(
			addByHandleErrorMessage(new AuthedFetchError(404, "", { error: "x", reason: "not_found" })),
		).toBe("No one with that handle.");
	});
});
