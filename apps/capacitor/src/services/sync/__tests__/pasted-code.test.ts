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

const {
	parsePastedCode,
	redeemPastedCode: redeemWith,
	PastedCodeError,
	PASTED_CODE_MESSAGES,
} = await import("../pasted-code");
const { SecretStorageUnavailableError } = await import("../../secure-store");

const completeLogin = vi.fn(async (_token: string) => {});
const redeemPastedCode = (raw: string) => redeemWith(raw, completeLogin);

let codeCount = 0;
/** A fresh code per test: a code that signed in stays joined for the whole run. */
function freshCode(): string {
	codeCount += 1;
	return `${String(codeCount).padStart(3, "0")}${"k".repeat(40)}`;
}

let CODE = "Kq7dX2pVb9sLmN4tR8wYc1eF6gH3jA0zQ5uIoP2sDfG";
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
	completeLogin.mockReset();
	completeLogin.mockResolvedValue();
	CODE = freshCode();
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
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue({ ok: false, status: 403, json: async () => ({}) }),
		);
		pending();
		expect(await problemOf(redeemPastedCode(`${CODE}.${STATE}`))).toBe("refused");
		expect(stillPending()).toBe(true);
	});

	it.each([
		["a server error", { ok: false, status: 503, json: async () => null }],
		["a rate limit", { ok: false, status: 429, json: async () => null }],
		["an answer without a session", { ok: true, status: 200, json: async () => ({}) }],
	])("says the server failed, not offline or expired, on %s (LESE-406)", async (_, answer) => {
		vi.stubGlobal("fetch", vi.fn().mockResolvedValue(answer));
		pending();
		expect(await problemOf(redeemPastedCode(`${CODE}.${STATE}`))).toBe("server");
		expect(stillPending()).toBe(true);
	});

	it("says the server is unreachable when the exchange cannot connect", async () => {
		vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
		pending();
		expect(await problemOf(redeemPastedCode(`${CODE}.${STATE}`))).toBe("offline");
		expect(stillPending()).toBe(true);
	});

	it("redeems the code with this app's verifier, signs in, then spends the pending sign-in", async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValue({ ok: true, json: async () => ({ token: "fresh" }) });
		vi.stubGlobal("fetch", fetchMock);
		pending(STATE, "my-verifier".padEnd(43, "x"));

		await redeemPastedCode(` ${CODE}.${STATE} `);
		expect(fetchMock).toHaveBeenCalledWith(
			"https://lesefluss.app/api/auth/mobile-handoff/exchange",
			expect.objectContaining({
				body: JSON.stringify({ code: CODE, verifier: "my-verifier".padEnd(43, "x") }),
			}),
		);
		expect(completeLogin).toHaveBeenCalledWith("fresh");
		expect(preferenceStore.has("sync_auth_state")).toBe(false);
		expect(secretStore.has("sync_auth_verifier")).toBe(false);
		expect(await problemOf(redeemPastedCode(`${freshCode()}.${STATE}`))).toBe("no-pending");
	});

	it("the same code again after it signed in does nothing and says nothing (LESE-405)", async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValue({ ok: true, json: async () => ({ token: "fresh" }) });
		vi.stubGlobal("fetch", fetchMock);
		pending();
		await redeemPastedCode(`${CODE}.${STATE}`);
		await expect(redeemPastedCode(`${CODE}.${STATE}`)).resolves.toBeUndefined();
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(completeLogin).toHaveBeenCalledTimes(1);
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
		await Promise.all([first, second]);
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(completeLogin).toHaveBeenCalledTimes(1);
	});

	it("a different code is never joined to one in flight (LESE-405)", async () => {
		const fetchMock = vi.fn().mockReturnValue(new Promise(() => {}));
		vi.stubGlobal("fetch", fetchMock);
		pending();
		const other = freshCode();
		void redeemPastedCode(`${CODE}.${STATE}`);
		void redeemPastedCode(`${other}.${STATE}`);
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
		const sent = fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body).code);
		expect(sent).toEqual([CODE, other]);
	});

	it("says the code was used when the session check fails, and a retry signs in without a new exchange (LESE-405)", async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValue({ ok: true, json: async () => ({ token: "fresh" }) });
		vi.stubGlobal("fetch", fetchMock);
		pending();
		completeLogin.mockRejectedValueOnce(new Error("Failed to verify session (503)"));

		const err = await redeemPastedCode(`${CODE}.${STATE}`).catch((e: unknown) => e);
		expect(err).toBeInstanceOf(PastedCodeError);
		expect((err as Error).message).toBe(PASTED_CODE_MESSAGES.unconfirmed);
		expect((err as Error).message).not.toContain("Start with Continue");

		await redeemPastedCode(`${CODE}.${STATE}`);
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(completeLogin.mock.calls).toEqual([["fresh"], ["fresh"]]);
	});

	it("keeps a keyring failure as it is: that session was ended and a retry cannot use it", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue({ ok: true, json: async () => ({ token: "fresh" }) }),
		);
		pending();
		const keyring = new SecretStorageUnavailableError("no keyring");
		completeLogin.mockRejectedValueOnce(keyring);
		await expect(redeemPastedCode(`${CODE}.${STATE}`)).rejects.toBe(keyring);
		expect(await problemOf(redeemPastedCode(`${CODE}.${STATE}`))).toBe("no-pending");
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
