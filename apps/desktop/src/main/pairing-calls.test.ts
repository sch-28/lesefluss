import { describe, expect, it, vi } from "vitest";
import type { ConnectorConfig } from "../../../../packages/core/src/connectors";
import {
	createPairEngine,
	newPairSecret,
	type PairCode,
	type PairSendQuestion,
} from "../../../../packages/core/src/pairing";
import {
	createKeyTestBudget,
	E_KEY_TEST_LIMIT,
	KEY_TEST_WINDOW_MS,
	KEY_TESTS_PER_WINDOW,
} from "./key-test-budget";
import { createPairCallHandler, markingSharedSaves } from "./pairing-calls";

const SECRET_KEY = "wJalrXUtnFEMI-K7MDENG-bPxRfiCYEXAMPLEKEY";
const ID = "a1b2c3d4e5f60001";
const s3: ConnectorConfig = {
	kind: "s3",
	endpoint: "https://s3.example.com",
	region: "eu-1",
	bucket: "books",
	prefix: "",
	pathStyle: true,
	accessKeyId: "AKIDEXAMPLE",
	secretAccessKey: SECRET_KEY,
	plainHttpConfirmed: false,
};

function side(held: Record<string, ConnectorConfig>, answer = true) {
	const saved: Array<{ id: string; config: unknown }> = [];
	const shared: string[] = [];
	const confirmSend = vi.fn(async (_q: PairSendQuestion) => answer);
	const handler = createPairCallHandler(
		createPairEngine({
			loadConfig: async (id) => held[id] ?? null,
			saveConfig: markingSharedSaves(
				async (id, config) => {
					saved.push({ id, config });
				},
				async (id) => {
					shared.push(id);
				},
			),
			confirmSend,
		}),
	);
	// Every answer crosses IPC as structured clone; the test keeps what the page would see.
	const seen: unknown[] = [];
	const call = async (op: string, ...args: unknown[]) => {
		const result = await handler({ op, args });
		seen.push(result);
		return result as never;
	};
	return { call, saved, shared, confirmSend, seen };
}

async function paired(answer = true) {
	const a = side({ [ID]: s3 }, answer);
	const b = side({});
	const code: PairCode = { sid: "ABCDEFGH", secret: newPairSecret() };
	const init: { handle: string; commitment: string } = await a.call("createInitiator");
	const resp: { handle: string; key: string } = await b.call("createResponder", {
		code,
		commitment: init.commitment,
	});
	const revealed: string = await a.call("revealKey", init.handle, { code, key: resp.key });
	const proved: { proof: string; checkWord: string } = await b.call(
		"acceptReveal",
		resp.handle,
		revealed,
	);
	const accepted: { ok: true; proof: string; checkWord: string } = await a.call(
		"acceptProof",
		init.handle,
		proved.proof,
	);
	expect(await b.call("verifyInitiator", resp.handle, accepted.proof)).toBe(true);
	expect(accepted.checkWord).toBe(proved.checkWord);
	return { a, b, ha: init.handle, hb: resp.handle, checkWord: proved.checkWord };
}

async function confirmBoth(p: Awaited<ReturnType<typeof paired>>) {
	await p.b.call("open", p.hb, await p.a.call("sealConfirm", p.ha));
	await p.a.call("open", p.ha, await p.b.call("sealConfirm", p.hb));
}

describe("pair:call (LESE-364)", () => {
	it("sends only after the native confirm that shows the check word, and main saves the keys", async () => {
		const p = await paired();
		await confirmBoth(p);
		const blob = await p.a.call("sealConnections", p.ha, {
			items: [{ id: ID, label: "Books" }],
			device: "Desktop app",
		});
		expect(p.a.confirmSend).toHaveBeenCalledWith({
			checkWord: p.checkWord,
			recipient: null,
			connections: [{ label: "Books (s3.example.com)", access: "own-key", keyEnd: null }],
		});
		const opened: { kind: string; items: unknown[] } = await p.b.call("open", p.hb, blob);
		expect(opened.kind).toBe("connections");
		await p.b.call("saveReceived", p.hb, ID, { plainHttpConfirmed: false, remember: false });
		expect(p.b.saved).toEqual([{ id: ID, config: s3 }]);
		expect(p.b.shared).toEqual([]);
		// The page side of both devices never saw a key, only handles, blobs and summaries.
		expect(JSON.stringify([...p.a.seen, ...p.b.seen])).not.toContain(SECRET_KEY);
	});

	it("passes who shared a connection on to her own device", async () => {
		const p = await paired();
		await confirmBoth(p);
		const sharedFrom = { userId: "user-mara", connectorId: "0123456789abcdef", name: "Mara" };
		const blob = await p.a.call("sealConnections", p.ha, {
			items: [{ id: ID, label: "Books", sharedFrom }],
			device: "Desktop app",
		});
		const opened: { items: unknown[] } = await p.b.call("open", p.hb, blob);
		expect(opened.items).toMatchObject([{ ok: true, connection: { sharedFrom } }]);
		await p.b.call("saveReceived", p.hb, ID, { plainHttpConfirmed: false, remember: false });
		expect(p.b.shared).toEqual([ID]);
	});

	it("the native dialog shows each label on one line, with main's own host", async () => {
		const p = await paired();
		await confirmBoth(p);
		await p.a.call("sealConnections", p.ha, {
			items: [{ id: ID, label: "Books\n(other.host)\nOnly if the other device shows: x" }],
			device: "Desktop app",
		});
		const [{ label }] = p.a.confirmSend.mock.calls[0]?.[0].connections ?? [{ label: "" }];
		expect(label).not.toMatch(/\n/);
		expect(label).toMatch(/ \(s3\.example\.com\)$/);
	});

	it("a Cancel in the native dialog sends nothing", async () => {
		const p = await paired(false);
		await confirmBoth(p);
		expect(
			await p.a.call("sealConnections", p.ha, { items: [{ id: ID, label: "Books" }], device: "x" }),
		).toBeNull();
	});

	it("never asks or seals before both devices confirmed the check word", async () => {
		const p = await paired();
		await expect(
			p.a.call("sealConnections", p.ha, { items: [{ id: ID, label: "Books" }], device: "x" }),
		).rejects.toThrow();
		expect(p.a.confirmSend).not.toHaveBeenCalled();
	});

	it("refuses unknown operations and malformed arguments", async () => {
		const { call } = side({});
		await expect(call("loadConfig", ID)).rejects.toThrow("E_PAIR_CALL");
		await expect(call("constructor")).rejects.toThrow("E_PAIR_CALL");
		const handler = createPairCallHandler(
			createPairEngine({ loadConfig: async () => null, saveConfig: async () => {} }),
		);
		await expect(handler(null)).rejects.toThrow("E_PAIR_CALL");
		await expect(handler({ op: "close", args: "x" })).rejects.toThrow("E_PAIR_CALL");
		await expect(handler({ op: "close", args: [1] })).rejects.toThrow("E_PAIR_CALL");
		await expect(
			handler({ op: "sealConnections", args: ["h", { items: "all", device: "x" }] }),
		).rejects.toThrow("E_PAIR_CALL");
		await expect(
			handler({
				op: "saveReceived",
				args: ["h", ID, { plainHttpConfirmed: "yes", remember: false }],
			}),
		).rejects.toThrow("E_PAIR_CALL");
		const sealWith = (sharedFrom: unknown) =>
			handler({
				op: "sealConnections",
				args: ["h", { items: [{ id: ID, label: "Books", sharedFrom }], device: "x" }],
			});
		await expect(sealWith({ userId: "u", connectorId: ID })).rejects.toThrow("E_PAIR_CALL");
		await expect(sealWith({ userId: "u", connectorId: ID, name: null, extra: 1 })).rejects.toThrow(
			"E_PAIR_CALL",
		);
		await expect(sealWith({ userId: "u", connectorId: ID, name: 7 })).rejects.toThrow(
			"E_PAIR_CALL",
		);
		await expect(
			handler({
				op: "saveReceived",
				args: ["h", ID, { plainHttpConfirmed: false, remember: false, saveAs: 5 }],
			}),
		).rejects.toThrow("E_PAIR_CALL");
	});
});

const BINDING = {
	scope: "account",
	initiator: { userId: "user-jan", handle: "jan" },
	responder: { userId: "user-mia", handle: "mia" },
};
const OTHER = { accessKeyId: "AKIAREADONLYMIA", secretAccessKey: "read-only-secret-for-mia" };

async function accountPaired() {
	const a = side({ [ID]: s3 });
	const b = side({});
	const code: PairCode = { sid: "ABCDEFGH", secret: newPairSecret() };
	const init: { handle: string; commitment: string } = await a.call("createInitiator", {
		scope: "account",
	});
	const resp: { handle: string; key: string } = await b.call("createResponder", {
		code,
		commitment: init.commitment,
		binding: BINDING,
	});
	const revealed: string = await a.call("revealKey", init.handle, {
		code,
		key: resp.key,
		binding: BINDING,
	});
	const proved: { proof: string } = await b.call("acceptReveal", resp.handle, revealed);
	const accepted: { ok: boolean; proof: string } = await a.call(
		"acceptProof",
		init.handle,
		proved.proof,
	);
	expect(accepted.ok).toBe(true);
	expect(await b.call("verifyInitiator", resp.handle, accepted.proof)).toBe(true);
	const p = { a, b, ha: init.handle, hb: resp.handle, checkWord: "" };
	await confirmBoth(p);
	return p;
}

describe("pair:call between two accounts (LESE-368)", () => {
	it("sends a different key, and the native confirm names the bound recipient and the key", async () => {
		const p = await accountPaired();
		const blob = await p.a.call("sealConnections", p.ha, {
			items: [{ id: ID, label: "Books" }],
			device: "Desktop app",
			credentials: { [ID]: OTHER },
		});
		expect(p.a.confirmSend).toHaveBeenCalledWith({
			checkWord: expect.any(String),
			recipient: "mia",
			connections: [{ label: "Books (s3.example.com)", access: "other-key", keyEnd: "YMIA" }],
		});
		await p.b.call("open", p.hb, blob);
		await p.b.call("saveReceived", p.hb, ID, {
			plainHttpConfirmed: false,
			remember: false,
			saveAs: "0123456789abcdef",
		});
		expect(p.b.saved).toEqual([{ id: "0123456789abcdef", config: { ...s3, ...OTHER } }]);
		expect(p.b.shared).toEqual(["0123456789abcdef"]);
		expect(JSON.stringify([...p.a.seen, ...p.b.seen])).not.toContain(SECRET_KEY);
	});

	it.each([
		["a key for a connection not sent", { a1b2c3d4e5f60002: OTHER }],
		["an extra field", { [ID]: { ...OTHER, endpoint: "https://evil.example" } }],
		["a missing secret", { [ID]: { accessKeyId: "AKIAREADONLYMIA" } }],
		["a mixed shape", { [ID]: { accessKeyId: "AKIAREADONLYMIA", password: "x" } }],
		["a number for a key", { [ID]: { accessKeyId: 1, secretAccessKey: "x" } }],
		["an overlong secret", { [ID]: { ...OTHER, secretAccessKey: "x".repeat(257) } }],
		["a list", [OTHER]],
		["an extra field beside a login", { [ID]: { username: "mia", password: "x", token: "y" } }],
		["a missing password", { [ID]: { username: "mia" } }],
		["an overlong password", { [ID]: { username: "mia", password: "x".repeat(1025) } }],
	])("refuses %s before the engine sees it", async (_what, credentials) => {
		const p = await accountPaired();
		await expect(
			p.a.call("sealConnections", p.ha, {
				items: [{ id: ID, label: "Books" }],
				device: "Desktop app",
				credentials,
			}),
		).rejects.toThrow("E_PAIR_CALL");
		expect(p.a.confirmSend).not.toHaveBeenCalled();
	});

	it("refuses a binding of the wrong shape or with a handle that could carry other text", async () => {
		const { call } = side({});
		const code = { sid: "ABCDEFGH", secret: newPairSecret() };
		const bad = [
			{ ...BINDING, scope: "self" },
			{ ...BINDING, extra: true },
			{ ...BINDING, responder: { userId: "user-mia", handle: "mia\nSend anyway" } },
			{ ...BINDING, responder: { userId: "user-mia" } },
		];
		for (const binding of bad) {
			await expect(call("createResponder", { code, commitment: "c", binding })).rejects.toThrow(
				"E_PAIR_CALL",
			);
			await expect(call("revealKey", "h", { code, key: "k", binding })).rejects.toThrow(
				"E_PAIR_CALL",
			);
		}
		await expect(call("createInitiator", { scope: "everyone" })).rejects.toThrow("E_PAIR_CALL");
	});

	it("tests a different key in main and answers only ok, the failing part and a text", async () => {
		const testConfig = vi.fn(async () => ({
			ok: false as const,
			part: "permission" as const,
			detail: "This key may not list books/",
		}));
		const handler = createPairCallHandler(
			createPairEngine({
				loadConfig: async (id) => (id === ID ? s3 : null),
				saveConfig: async () => {},
				testConfig,
			}),
		);
		expect(await handler({ op: "testWith", args: [ID, OTHER] })).toEqual({
			ok: false,
			part: "permission",
			detail: "This key may not list books/",
		});
		expect(testConfig).toHaveBeenCalledWith({ ...s3, ...OTHER });
		await expect(
			handler({ op: "testWith", args: [ID, { ...OTHER, region: "x" }] }),
		).rejects.toThrow("E_PAIR_CALL");
		await expect(handler({ op: "testWith", args: [ID] })).rejects.toThrow("E_PAIR_CALL");
	});

	it("checks a typed own key on main, with the same shape checks (LESE-377)", async () => {
		const handler = createPairCallHandler(
			createPairEngine({
				loadConfig: async (id) => (id === ID ? s3 : null),
				saveConfig: async () => {},
			}),
		);
		expect(await handler({ op: "checkOwnKey", args: [ID, OTHER] })).toBe(false);
		expect(
			await handler({ op: "checkOwnKey", args: [ID, { ...OTHER, accessKeyId: s3.accessKeyId }] }),
		).toBe(true);
		await expect(
			handler({ op: "checkOwnKey", args: [ID, { ...OTHER, region: "x" }] }),
		).rejects.toThrow("E_PAIR_CALL");
		await expect(handler({ op: "checkOwnKey", args: [ID] })).rejects.toThrow("E_PAIR_CALL");
	});

	it("refuses pairing key tests beyond a few per minute", async () => {
		let now = 0;
		const testConfig = vi.fn(async () => ({ ok: true as const, detail: "Found 3 books" }));
		const handler = createPairCallHandler(
			createPairEngine({
				loadConfig: async (id) => (id === ID ? s3 : null),
				saveConfig: async () => {},
				testConfig,
			}),
			{ keyTests: createKeyTestBudget(() => now) },
		);
		const test = () => handler({ op: "testWith", args: [ID, OTHER] });
		for (let i = 0; i < KEY_TESTS_PER_WINDOW; i++) await test();
		await expect(test()).rejects.toThrow(new Error(E_KEY_TEST_LIMIT));
		expect(testConfig).toHaveBeenCalledTimes(KEY_TESTS_PER_WINDOW);
		now += KEY_TEST_WINDOW_MS;
		expect(await test()).toMatchObject({ ok: true });
	});
});
