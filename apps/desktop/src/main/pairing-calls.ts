import { CREDENTIAL_MAX } from "../../../../packages/core/src/connectors";
import type {
	PairBinding,
	PairCredentials,
	PairEngine,
	PairSendItem,
	PairSharedFrom,
} from "../../../../packages/core/src/pairing";
import { validateHandle } from "../../../../packages/core/src/social";
import { createKeyTestBudget, E_KEY_TEST_LIMIT, type KeyTestBudget } from "./key-test-budget";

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
	"testWith",
	"checkOwnKey",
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

/**
 * The engine takes `saveAs` only for keys from another account: those are
 * marked as shared before they are saved, so a failed save stays unwritable.
 */
export function markingSharedSaves(
	engine: PairEngine,
	markShared: (id: string) => Promise<void>,
): PairEngine {
	return {
		...engine,
		async saveReceived(handle, id, input) {
			if (input.saveAs !== undefined) await markShared(input.saveAs);
			return engine.saveReceived(handle, id, input);
		},
	};
}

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
/** Exactly these keys, so nothing the page adds rides along into the engine. */
const exactly = (value: unknown, keys: readonly string[]): Record<string, unknown> => {
	const r = record(value);
	const own = Object.keys(r);
	if (own.length !== keys.length || !keys.every((key) => own.includes(key))) refuse();
	return r;
};
const account = (value: unknown) => {
	const a = exactly(value, ["userId", "handle"]);
	const handle = text(a.handle, 64);
	// The send dialog shows it as the recipient: no line breaks or other text can ride in it.
	if (!validateHandle(handle).ok) refuse();
	return { userId: text(a.userId, 64), handle };
};
const binding = (value: unknown): PairBinding | undefined => {
	if (value === undefined) return undefined;
	const b = exactly(value, ["scope", "initiator", "responder"]);
	if (b.scope !== "account") refuse();
	return { scope: "account", initiator: account(b.initiator), responder: account(b.responder) };
};
// An empty OPDS name or password is a catalog without login.
const loose = (value: unknown, max: number): string => {
	if (typeof value !== "string" || value.length > max) refuse();
	return value;
};
const credentials = (value: unknown): PairCredentials => {
	const keys = Object.keys(record(value));
	if (keys.includes("accessKeyId")) {
		const c = exactly(value, ["accessKeyId", "secretAccessKey"]);
		return {
			accessKeyId: text(c.accessKeyId, CREDENTIAL_MAX.accessKeyId),
			secretAccessKey: text(c.secretAccessKey, CREDENTIAL_MAX.secretAccessKey),
		};
	}
	const c = exactly(value, ["username", "password"]);
	return {
		username: loose(c.username, CREDENTIAL_MAX.username),
		password: loose(c.password, CREDENTIAL_MAX.password),
	};
};

const sharedFrom = (value: unknown): PairSharedFrom => {
	const s = exactly(value, ["userId", "connectorId", "name"]);
	return {
		userId: text(s.userId, 64),
		connectorId: text(s.connectorId, 64),
		name: s.name === null ? null : text(s.name, 64),
	};
};
const sendItem = (value: unknown): PairSendItem => {
	const i = record(value);
	return {
		id: text(i.id, 64),
		label: text(i.label),
		...(i.sharedFrom === undefined ? {} : { sharedFrom: sharedFrom(i.sharedFrom) }),
	};
};

/**
 * Checks a page call's shape and runs it on main's engine, so the page never
 * holds a key: it names a pairing by its handle and sees only sealed blobs,
 * check words and connections without their keys.
 */
export function createPairCallHandler(
	engine: PairEngine,
	{ keyTests = createKeyTestBudget() }: { keyTests?: KeyTestBudget } = {},
) {
	const takeKeyTest = () => {
		if (!keyTests.take()) throw new Error(E_KEY_TEST_LIMIT);
	};
	return async (payload: unknown): Promise<unknown> => {
		const { op, args } = record(payload);
		if (typeof op !== "string" || !(PAIR_OPS as readonly string[]).includes(op)) refuse();
		if (!Array.isArray(args) || args.length > 3) refuse();
		const [a, b, c] = args;
		switch (op as PairOp) {
			case "createInitiator": {
				if (a === undefined) return engine.createInitiator();
				const { scope } = exactly(a, ["scope"]);
				if (scope !== "self" && scope !== "account") refuse();
				return engine.createInitiator({ scope });
			}
			case "createResponder": {
				const input = record(a);
				return engine.createResponder({
					code: code(input.code),
					commitment: text(input.commitment),
					binding: binding(input.binding),
				});
			}
			case "revealKey": {
				const input = record(b);
				return engine.revealKey(text(a), {
					code: code(input.code),
					key: text(input.key),
					binding: binding(input.binding),
				});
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
				const items = input.items.map(sendItem);
				let typed: Record<string, PairCredentials> | undefined;
				if (input.credentials !== undefined) {
					const ids = new Set(items.map((item) => item.id));
					const entries = Object.entries(record(input.credentials));
					if (entries.some(([id]) => !ids.has(id))) refuse();
					typed = Object.fromEntries(entries.map(([id, value]) => [id, credentials(value)]));
				}
				return engine.sealConnections(text(a), {
					items,
					device: text(input.device, 64),
					...(typed ? { credentials: typed } : {}),
				});
			}
			case "testWith": {
				const id = text(a, 64);
				const typed = credentials(b);
				takeKeyTest();
				return engine.testWith(id, typed);
			}
			case "checkOwnKey":
				return engine.checkOwnKey(text(a, 64), credentials(b));
			case "open":
				return engine.open(text(a), text(b, MAX_BLOB));
			case "saveReceived": {
				const input = record(c);
				return engine.saveReceived(text(a), text(b, 64), {
					plainHttpConfirmed: flag(input.plainHttpConfirmed),
					remember: flag(input.remember),
					...(input.saveAs === undefined ? {} : { saveAs: text(input.saveAs, 64) }),
				});
			}
			case "close":
				return engine.close(text(a));
		}
	};
}
