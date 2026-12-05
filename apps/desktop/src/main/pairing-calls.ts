import type { PairEngine } from "../../../../packages/core/src/pairing";

/** The engine operations the page may call; anything else is refused. */
export const PAIR_OPS = [
	"createInitiator",
	"createResponder",
	"revealKey",
	"acceptReveal",
	"acceptProof",
	"verifyInitiator",
	"sealConfirm",
	"sealConnections",
	"open",
	"saveReceived",
	"close",
] as const satisfies ReadonlyArray<keyof PairEngine>;

export type PairOp = (typeof PAIR_OPS)[number];

const MAX_ITEMS = 50;
const MAX_TEXT = 200;
// Room for the largest sealed message the relay takes (64 KiB, base64url).
const MAX_BLOB = 96 * 1024;

export const E_PAIR_CALL = "E_PAIR_CALL";

function refuse(): never {
	throw new Error(`${E_PAIR_CALL}: refused a pairing call`);
}

const text = (value: unknown, max = MAX_TEXT): string => {
	if (typeof value !== "string" || value.length === 0 || value.length > max) refuse();
	return value;
};
const flag = (value: unknown): boolean => {
	if (typeof value !== "boolean") refuse();
	return value;
};
const record = (value: unknown): Record<string, unknown> => {
	if (typeof value !== "object" || value === null || Array.isArray(value)) refuse();
	return value as Record<string, unknown>;
};
const code = (value: unknown) => {
	const c = record(value);
	return { sid: text(c.sid, 16), secret: text(c.secret, 32) };
};

/**
 * Checks a page call's shape and runs it on main's engine, so the page never
 * holds a key: it names a pairing by its handle and sees only sealed blobs,
 * check words and connections without their keys.
 */
export function createPairCallHandler(engine: PairEngine) {
	return async (payload: unknown): Promise<unknown> => {
		const { op, args } = record(payload);
		if (typeof op !== "string" || !(PAIR_OPS as readonly string[]).includes(op)) refuse();
		if (!Array.isArray(args) || args.length > 3) refuse();
		const [a, b, c] = args;
		switch (op as PairOp) {
			case "createInitiator":
				return engine.createInitiator();
			case "createResponder": {
				const input = record(a);
				return engine.createResponder({
					code: code(input.code),
					commitment: text(input.commitment),
				});
			}
			case "revealKey": {
				const input = record(b);
				return engine.revealKey(text(a), { code: code(input.code), key: text(input.key) });
			}
			case "acceptReveal":
				return engine.acceptReveal(text(a), text(b));
			case "acceptProof":
				return engine.acceptProof(text(a), text(b));
			case "verifyInitiator":
				return engine.verifyInitiator(text(a), text(b));
			case "sealConfirm":
				return engine.sealConfirm(text(a));
			case "sealConnections": {
				const input = record(b);
				if (!Array.isArray(input.items) || input.items.length > MAX_ITEMS) refuse();
				const items = input.items.map((item) => {
					const i = record(item);
					return { id: text(i.id, 64), label: text(i.label) };
				});
				return engine.sealConnections(text(a), { items, device: text(input.device, 64) });
			}
			case "open":
				return engine.open(text(a), text(b, MAX_BLOB));
			case "saveReceived": {
				const input = record(c);
				return engine.saveReceived(text(a), text(b, 64), {
					plainHttpConfirmed: flag(input.plainHttpConfirmed),
					remember: flag(input.remember),
				});
			}
			case "close":
				return engine.close(text(a));
		}
	};
}
