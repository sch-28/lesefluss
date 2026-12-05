import { describe, expect, it, vi } from "vitest";
import type { ConnectorConfig } from "../../../../packages/core/src/connectors";
import {
	createPairEngine,
	newPairSecret,
	type PairCode,
} from "../../../../packages/core/src/pairing";
import { createPairCallHandler } from "./pairing-calls";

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
	const confirmSend = vi.fn(async (_q: { checkWord: string; labels: string[] }) => answer);
	const handler = createPairCallHandler(
		createPairEngine({
			loadConfig: async (id) => held[id] ?? null,
			saveConfig: async (id, config) => {
				saved.push({ id, config });
			},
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
	return { call, saved, confirmSend, seen };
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
			labels: ["Books (s3.example.com)"],
		});
		const opened: { kind: string; items: unknown[] } = await p.b.call("open", p.hb, blob);
		expect(opened.kind).toBe("connections");
		await p.b.call("saveReceived", p.hb, ID, { plainHttpConfirmed: false, remember: false });
		expect(p.b.saved).toEqual([{ id: ID, config: s3 }]);
		// The page side of both devices never saw a key, only handles, blobs and summaries.
		expect(JSON.stringify([...p.a.seen, ...p.b.seen])).not.toContain(SECRET_KEY);
	});

	it("the native dialog shows each label on one line, with main's own host", async () => {
		const p = await paired();
		await confirmBoth(p);
		await p.a.call("sealConnections", p.ha, {
			items: [{ id: ID, label: "Books\n(other.host)\nOnly if the other device shows: x" }],
			device: "Desktop app",
		});
		const [label] = p.a.confirmSend.mock.calls[0]?.[0].labels ?? [];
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
	});
});
