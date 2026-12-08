import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const preferenceStore = new Map<string, string>();
const secretStore = new Map<string, string>();

vi.mock("@capacitor/preferences", () => ({
	Preferences: {
		get: vi.fn(async ({ key }: { key: string }) => ({ value: preferenceStore.get(key) ?? null })),
		set: vi.fn(async ({ key, value }: { key: string; value: string }) => {
			preferenceStore.set(key, value);
		}),
		remove: vi.fn(async ({ key }: { key: string }) => {
			preferenceStore.delete(key);
		}),
	},
}));

vi.mock("../../secure-store", async (importOriginal) => ({
	...(await importOriginal<object>()),
	getSecretStore: () => ({
		get: async (key: string) => secretStore.get(key) ?? null,
		set: async (key: string, value: string) => {
			secretStore.set(key, value);
		},
		remove: async (key: string) => {
			secretStore.delete(key);
		},
	}),
}));

vi.mock("../auth-client", () => ({
	SYNC_URL: "https://lesefluss.app",
	syncAuthClient: null,
}));

const { parsePastedCode, redeemPastedCode, PastedCodeError, PASTED_CODE_MESSAGES } = await import(
	"../pasted-code"
);

const CODE = "Kq7dX2pVb9sLmN4tR8wYc1eF6gH3jA0zQ5uIoP2sDfG";
const STATE = "0b7e4d1c-2f9a-4e8b-9c3d-5a6f7e8d9c0b";

function pending(state = STATE, verifier = "v".repeat(43)) {
	preferenceStore.set("sync_auth_state", state);
	secretStore.set("sync_auth_verifier", verifier);
}

function stillPending() {
	return preferenceStore.has("sync_auth_state") && secretStore.has("sync_auth_verifier");
}

async function problemOf(promise: Promise<unknown>) {
	const err = await promise.then(
		() => null,
		(e: unknown) => e,
	);
	expect(err).toBeInstanceOf(PastedCodeError);
	return (err as InstanceType<typeof PastedCodeError>).problem;
}

beforeEach(() => {
	preferenceStore.clear();
	secretStore.clear();
});
afterEach(() => vi.unstubAllGlobals());

describe("parsePastedCode (LESE-399)", () => {
	it("splits the page's code into the hand-over code and the sign-in's state", () => {
		expect(parsePastedCode(`${CODE}.${STATE}`)).toEqual({ code: CODE, state: STATE });
	});

	it("drops whitespace a copy or a line wrap adds", () => {
		expect(parsePastedCode(`  ${CODE.slice(0, 20)}\n${CODE.slice(20)}.${STATE}\n`)).toEqual({
			code: CODE,
			state: STATE,
		});
	});

	it.each([
		["empty", ""],
		["the code alone", CODE],
		["a short code", `${CODE.slice(1)}.${STATE}`],
		["a long code", `${CODE}x.${STATE}`],
		["no state", `${CODE}.`],
		["a third part", `${CODE}.${STATE}.x`],
		["foreign characters", `${CODE.slice(1)}+.${STATE}`],
		["a link", `https://lesefluss.app/?code=${CODE}`],
	])("refuses %s", (_name, raw) => {
		expect(parsePastedCode(raw)).toBeNull();
	});
});

describe("redeemPastedCode (LESE-399)", () => {
	it("refuses what is not a code without a request", async () => {
		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);
		pending();
		expect(await problemOf(redeemPastedCode("hello"))).toBe("not-a-code");
		expect(fetchMock).not.toHaveBeenCalled();
		expect(stillPending()).toBe(true);
	});

	it("needs a sign-in this app started", async () => {
		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);
		expect(await problemOf(redeemPastedCode(`${CODE}.${STATE}`))).toBe("no-pending");
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("never sends the verifier for a code from another sign-in, and keeps the pending one", async () => {
		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);
		pending("another-state");
		expect(await problemOf(redeemPastedCode(`${CODE}.${STATE}`))).toBe("other-sign-in");
		expect(fetchMock).not.toHaveBeenCalled();
		expect(stillPending()).toBe(true);
	});

	it("an expired or used code signs nothing in and leaves the pending sign-in for the right code", async () => {
		vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, json: async () => ({}) }));
		pending();
		expect(await problemOf(redeemPastedCode(`${CODE}.${STATE}`))).toBe("refused");
		expect(stillPending()).toBe(true);
	});

	it("says the server is unreachable when the exchange cannot connect", async () => {
		vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
		pending();
		expect(await problemOf(redeemPastedCode(`${CODE}.${STATE}`))).toBe("offline");
		expect(stillPending()).toBe(true);
	});

	it("redeems the code with this app's verifier, then spends the pending sign-in", async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValue({ ok: true, json: async () => ({ token: "fresh" }) });
		vi.stubGlobal("fetch", fetchMock);
		pending(STATE, "my-verifier".padEnd(43, "x"));

		await expect(redeemPastedCode(` ${CODE}.${STATE} `)).resolves.toBe("fresh");
		expect(fetchMock).toHaveBeenCalledWith(
			"https://lesefluss.app/api/auth/mobile-handoff/exchange",
			expect.objectContaining({
				body: JSON.stringify({ code: CODE, verifier: "my-verifier".padEnd(43, "x") }),
			}),
		);
		expect(preferenceStore.has("sync_auth_state")).toBe(false);
		expect(secretStore.has("sync_auth_verifier")).toBe(false);
		expect(await problemOf(redeemPastedCode(`${CODE}.${STATE}`))).toBe("no-pending");
	});

	it("a double submit makes one exchange, since the server burns a code on first use", async () => {
		let resolve!: (value: unknown) => void;
		const fetchMock = vi.fn().mockReturnValue(
			new Promise((r) => {
				resolve = r;
			}),
		);
		vi.stubGlobal("fetch", fetchMock);
		pending();
		const first = redeemPastedCode(`${CODE}.${STATE}`);
		const second = redeemPastedCode(`${CODE}.${STATE}`);
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
		resolve({ ok: true, json: async () => ({ token: "fresh" }) });
		await expect(Promise.all([first, second])).resolves.toEqual(["fresh", "fresh"]);
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("words every problem for the field", () => {
		expect(PASTED_CODE_MESSAGES["other-sign-in"]).toBe(
			"This code is from another sign-in. Start again with Continue in your browser.",
		);
		expect(new PastedCodeError("refused").message).toBe(
			"This code has expired or was already used. Start the sign-in again.",
		);
	});
});
