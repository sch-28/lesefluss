import { type ConnectorConfig, type TestResult, withoutCredentials } from "../connectors";
import { CONNECTOR_ID_PATTERN, type ConnectorKind } from "../sync";
import { type PairCode, randomCodeText } from "./code";
import {
	checkPairCredentials,
	connectorDisplayHost,
	decodePairMessage,
	encodeConfirm,
	encodeConnections,
	type PairAccess,
	type PairConnection,
	type PairCredentials,
	type PairReceived,
	type PairSharedFrom,
	scrubPairLabel,
	swapPairCredentials,
} from "./payload";
import {
	newPairKeyPair,
	type PairBinding,
	PairChannel,
	PairRefusedError,
	type PairScope,
	pairKeyCommitment,
	toBase64Url,
} from "./protocol";

/** A received connection as the page sees it: its keys stay with the engine until saved. */
export type PairOffered = {
	id: string;
	kind: ConnectorKind;
	label: string;
	displayHost: string;
	plainHttp: boolean;
	access: PairAccess;
	config: ConnectorConfig;
	/** `account`: from another account, saved under an id of its own here. */
	scope: PairScope;
	/**
	 * From another account: that account as bound into the pairing keys, its
	 * name left for the page to fill in. From her own device: the account that
	 * device received it from, or null.
	 */
	sharedFrom: PairSharedFrom | null;
};

export type PairOpened =
	| { kind: "confirm" }
	| {
			kind: "connections";
			device: string;
			items: Array<
				{ ok: true; connection: PairOffered } | { ok: false; label: string; problem: string }
			>;
	  };

/** `sharedFrom` only for a connection this device received; such a one goes to her own devices only. */
export type PairSendItem = { id: string; label: string; sharedFrom?: PairSharedFrom };

/** One connection as the desktop's own send dialog names it. */
export type PairSendLine = {
	/** The label without any credential, then the host from the stored config. */
	label: string;
	access: PairAccess;
	/** The last characters of the different key's id or name; null with the own key. */
	keyEnd: string | null;
};

export type PairSendQuestion = {
	checkWord: string;
	/** The responder's handle as bound in the pairing; null between one account's devices. */
	recipient: string | null;
	connections: PairSendLine[];
};

/** The answer of a connection test, as the page shows it; `part` says which field to mark. */
export type PairKeyTest = TestResult;

export const PAIR_OWN_KEY_ERROR = "E_PAIR_OWN_KEY";

/**
 * Different keys that are the sender's own. The pairing stays open for
 * other keys; the message carries the connection ids, as it is all that
 * crosses the desktop's IPC.
 */
export class PairOwnKeyError extends Error {
	constructor(readonly ids: readonly string[]) {
		super(`${PAIR_OWN_KEY_ERROR} ${ids.join(",")}`);
	}
}

/** The connection ids of an own-key refusal, also from an error that crossed IPC; else null. */
export function pairOwnKeyRefused(err: unknown): string[] | null {
	const message = err instanceof Error ? err.message : "";
	const ids = new RegExp(`${PAIR_OWN_KEY_ERROR} ([0-9a-f]{16}(?:,[0-9a-f]{16})*)`).exec(
		message,
	)?.[1];
	return ids ? ids.split(",") : null;
}

export type PairEngineDeps = {
	/** The full config, with its keys; null when this device has none. */
	loadConfig(id: string): Promise<ConnectorConfig | null>;
	/** `shared`: keys another account shared, received from her or passed on by one of her own devices. */
	saveConfig(
		id: string,
		config: ConnectorConfig,
		options: { remember: boolean; shared: boolean },
	): Promise<void>;
	/**
	 * Asked right before connections are sealed; the desktop shows its own
	 * dialog here, so a page that was taken over cannot send on its own. Each
	 * label carries the host from the stored config, not from the caller.
	 * `recipient` is the other account's handle as bound into the pairing keys;
	 * null between devices of one account.
	 */
	confirmSend?(input: PairSendQuestion): Promise<boolean>;
	/** Runs the connection test on a config the page never sees; without it testWith is refused. */
	testConfig?(config: ConnectorConfig): Promise<PairKeyTest>;
	now?(): number;
};

/**
 * The keys and the channel of each pairing, behind an opaque handle. One
 * implementation for every platform: the page runs it on Android and the web,
 * the desktop's main process runs it so its page never holds a key.
 */
export type PairEngine = {
	/**
	 * The initiator's key stays hidden behind its commitment until revealKey.
	 * Between two accounts only the initiator sends connections.
	 */
	createInitiator(input?: { scope?: PairScope }): Promise<{ handle: string; commitment: string }>;
	/** `binding` names both accounts as the relay told them; only between two accounts. */
	createResponder(input: { code: PairCode; commitment: string; binding?: PairBinding }): Promise<{
		handle: string;
		key: string;
	}>;
	/**
	 * The initiator's key, given once the responder's key is fixed. An account
	 * pairing needs `binding`, a pairing of one account must not have one.
	 */
	revealKey(
		handle: string,
		input: { code: PairCode; key: string; binding?: PairBinding },
	): Promise<string>;
	/** The responder checks the revealed key against its commitment, then proves first. */
	acceptReveal(handle: string, initiatorKey: string): Promise<{ proof: string; checkWord: string }>;
	/** The initiator checks the responder's proof and gives its own, or the pairing fails. */
	acceptProof(
		handle: string,
		proof: string,
	): Promise<{ ok: true; proof: string; checkWord: string } | { ok: false }>;
	verifyInitiator(handle: string, proof: string): Promise<boolean>;
	/** The user said the check word matches. */
	sealConfirm(handle: string): Promise<string>;
	/**
	 * Null when the user said no in the send confirmation. `credentials` sends
	 * a connection with a different key in place of the stored one; only to
	 * another account.
	 */
	sealConnections(
		handle: string,
		input: {
			items: PairSendItem[];
			device: string;
			credentials?: Record<string, PairCredentials>;
		},
	): Promise<string | null>;
	/** Whether a different key can list the stored connection's folder. */
	testWith(id: string, credentials: PairCredentials): Promise<PairKeyTest>;
	/**
	 * Whether a typed key is the stored one, asked before the code is shown.
	 * Each new key spends one of the connection's typed-key sends; sealing the
	 * key checked last spends none again.
	 */
	checkOwnKey(id: string, credentials: PairCredentials): Promise<boolean>;
	open(handle: string, blob: string): Promise<PairOpened>;
	/**
	 * Saves the keys of one connection opened before; the page writes the row.
	 * `saveAs`: the id it has here, required for one from another account and refused otherwise.
	 */
	saveReceived(
		handle: string,
		id: string,
		input: { plainHttpConfirmed: boolean; remember: boolean; saveAs?: string },
	): Promise<void>;
	close(handle: string): void;
};

// More than one dialog can open twice at most; a page that opens more is refused.
const MAX_OPEN_PAIRINGS = 4;
/** Own-key refusals one pairing survives; each tells a taken-over page whether its guess was the stored key. */
const MAX_OWN_KEY_REFUSALS = 3;
/**
 * Sends with a typed key one connection takes across pairings, within the
 * window. Every attempt counts, not only refusals: a wrong guess at the stored
 * secret goes through, so only the right one is refused, and a taken-over page
 * could otherwise open pairing after pairing and keep guessing a weak password.
 */
const MAX_TYPED_KEY_SENDS_PER_CONNECTION = 6;
const TYPED_KEY_WINDOW_MS = 60 * 60_000;
const HANDLE_LENGTH = 26;
/** Past the server's 5 minutes no pairing can go on; a page that reloaded never closes its own. */
const PAIRING_LIFETIME_MS = 10 * 60_000;

type Pairing = {
	role: "initiator" | "responder";
	scope: PairScope;
	/** Always null in self scope; an account initiator gets it only at revealKey. */
	binding: PairBinding | null;
	startedAt: number;
	privateKey: CryptoKey;
	key: string;
	/** The responder's: the code it joined and the initiator's commitment. */
	joined: { code: PairCode; commitment: string } | null;
	/** The initiator's: derived on revealKey, trusted once the responder's proof checks out. */
	pending: PairChannel | null;
	channel: PairChannel | null;
	confirmedHere: boolean;
	confirmedThere: boolean;
	sent: boolean;
	sealing: boolean;
	ownKeyRefusals: number;
	received: Map<string, PairReceived> | null;
};

const KEY_END_LENGTH = 4;

function keyEndOf(config: ConnectorConfig): string {
	const id = config.kind === "s3" ? config.accessKeyId.trim() : config.username;
	return id.slice(-KEY_END_LENGTH);
}

export function createPairEngine(deps: PairEngineDeps): PairEngine {
	const pairings = new Map<string, Pairing>();
	const typedKeySendsAt = new Map<string, number[]>();
	const recentTypedKeySends = (id: string, now: number): number[] => {
		const recent = (typedKeySendsAt.get(id) ?? []).filter((at) => now - at < TYPED_KEY_WINDOW_MS);
		typedKeySendsAt.set(id, recent);
		return recent;
	};
	// Keyed with a secret of this engine's own, so the remembered key is no plain digest of a password.
	const lastCheckedKey = new Map<string, string>();
	let keyMac: Promise<CryptoKey> | null = null;
	const keyDigest = async (credentials: PairCredentials) => {
		keyMac ??= crypto.subtle.generateKey({ name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
		const text =
			"accessKeyId" in credentials
				? JSON.stringify(["s3", credentials.accessKeyId, credentials.secretAccessKey])
				: JSON.stringify(["opds", credentials.username, credentials.password]);
		const mac = await crypto.subtle.sign("HMAC", await keyMac, new TextEncoder().encode(text));
		return toBase64Url(new Uint8Array(mac));
	};
	const spentOnCheck = async (id: string, credentials: PairCredentials) =>
		lastCheckedKey.has(id) && lastCheckedKey.get(id) === (await keyDigest(credentials));

	const get = (handle: string): Pairing => {
		const pairing = typeof handle === "string" ? pairings.get(handle) : undefined;
		if (!pairing) throw new PairRefusedError();
		return pairing;
	};
	const channelOf = (pairing: Pairing): PairChannel => {
		if (!pairing.channel?.verified) throw new PairRefusedError();
		return pairing.channel;
	};
	const start = async (role: Pairing["role"], scope: PairScope) => {
		const now = (deps.now ?? Date.now)();
		for (const [handle, open] of pairings) {
			if (now - open.startedAt > PAIRING_LIFETIME_MS) pairings.delete(handle);
		}
		if (pairings.size >= MAX_OPEN_PAIRINGS) throw new PairRefusedError();
		const { privateKey, publicKey } = await newPairKeyPair();
		const handle = randomCodeText(HANDLE_LENGTH);
		const pairing: Pairing = {
			role,
			scope,
			binding: null,
			startedAt: now,
			privateKey,
			key: publicKey,
			joined: null,
			pending: null,
			channel: null,
			confirmedHere: false,
			confirmedThere: false,
			sent: false,
			sealing: false,
			ownKeyRefusals: 0,
			received: null,
		};
		pairings.set(handle, pairing);
		return { handle, pairing };
	};
	const sendable = async (
		items: readonly PairSendItem[],
		device: string,
		credentials: Record<string, PairCredentials>,
		scope: PairScope,
	) => {
		const overridden = Object.keys(credentials);
		const connections: PairConnection[] = [];
		const lines: PairSendLine[] = [];
		const ownKeys: string[] = [];
		let notFitting: string | null = null;
		for (const item of items) {
			if (item.sharedFrom && scope === "account") {
				throw new Error(`${item.label} was shared with you; only its owner can share it`);
			}
			const stored = await deps.loadConfig(item.id);
			if (!stored) throw new Error(`${item.label} is not connected on this device`);
			const typed = overridden.includes(item.id) ? credentials[item.id] : undefined;
			const checked = typed
				? checkPairCredentials(stored, typed)
				: { ok: true as const, config: stored };
			if (!checked.ok && checked.problem === "own-key") {
				ownKeys.push(item.id);
				continue;
			}
			if (!checked.ok) {
				notFitting ??= item.label;
				continue;
			}
			const { config } = checked;
			const host = connectorDisplayHost(stored) ?? stored.kind;
			const label = scrubPairLabel(item.label, [stored, config], host);
			const access: PairAccess = typed ? "other-key" : "own-key";
			connections.push({
				id: item.id,
				kind: config.kind,
				label,
				access,
				config,
				...(item.sharedFrom ? { sharedFrom: item.sharedFrom } : {}),
			});
			lines.push({ label: `${label} (${host})`, access, keyEnd: typed ? keyEndOf(config) : null });
		}
		if (ownKeys.length > 0) throw new PairOwnKeyError(ownKeys);
		if (notFitting) throw new Error(`The different key for ${notFitting} does not fit it`);
		return { plaintext: encodeConnections(device, connections), lines };
	};

	const fail = (handle: string): never => {
		pairings.delete(handle);
		throw new PairRefusedError();
	};

	return {
		async createInitiator(input) {
			const { handle, pairing } = await start("initiator", input?.scope ?? "self");
			return { handle, commitment: await pairKeyCommitment(pairing.key) };
		},

		async createResponder({ code, commitment, binding }) {
			const { handle, pairing } = await start("responder", binding ? "account" : "self");
			pairing.joined = { code, commitment };
			pairing.binding = binding ?? null;
			return { handle, key: pairing.key };
		},

		async revealKey(handle, { code, key, binding }) {
			const pairing = get(handle);
			if (pairing.role !== "initiator" || pairing.pending || pairing.channel) return fail(handle);
			if ((pairing.scope === "account") !== Boolean(binding)) return fail(handle);
			pairing.binding = binding ?? null;
			try {
				pairing.pending = await PairChannel.derive({
					role: "initiator",
					code,
					privateKey: pairing.privateKey,
					initiatorKey: pairing.key,
					responderKey: key,
					binding,
				});
			} catch {
				return fail(handle);
			}
			return pairing.key;
		},

		async acceptReveal(handle, initiatorKey) {
			const pairing = get(handle);
			const { joined } = pairing;
			if (pairing.role !== "responder" || !joined || pairing.channel) return fail(handle);
			try {
				if ((await pairKeyCommitment(initiatorKey)) !== joined.commitment) return fail(handle);
				pairing.channel = await PairChannel.derive({
					role: "responder",
					code: joined.code,
					privateKey: pairing.privateKey,
					initiatorKey,
					responderKey: pairing.key,
					binding: pairing.binding ?? undefined,
				});
				return { proof: await pairing.channel.ownProof(), checkWord: pairing.channel.checkWord };
			} catch {
				return fail(handle);
			}
		},

		async acceptProof(handle, proof) {
			const pairing = get(handle);
			const channel = pairing.pending;
			if (pairing.role !== "initiator" || !channel || pairing.channel) return fail(handle);
			try {
				if (!(await channel.checkPeerProof(proof))) {
					pairings.delete(handle);
					return { ok: false };
				}
				pairing.channel = channel;
				return { ok: true, proof: await channel.ownProof(), checkWord: channel.checkWord };
			} catch {
				pairings.delete(handle);
				return { ok: false };
			}
		},

		async verifyInitiator(handle, proof) {
			const pairing = get(handle);
			if (pairing.role !== "responder" || !pairing.channel) return fail(handle);
			const ok = await pairing.channel.checkPeerProof(proof);
			if (!ok) pairings.delete(handle);
			return ok;
		},

		async sealConfirm(handle) {
			const pairing = get(handle);
			if (pairing.confirmedHere) return fail(handle);
			const blob = await channelOf(pairing).seal(encodeConfirm(), false);
			pairing.confirmedHere = true;
			return blob;
		},

		async sealConnections(handle, { items, device, credentials = {} }) {
			// Awaited before the pairing is read and checked, so no other call can slip in between them and `sealing`.
			const spent = new Set<string>();
			for (const [id, typed] of Object.entries(credentials)) {
				if (await spentOnCheck(id, typed)) spent.add(id);
			}
			const pairing = get(handle);
			if (!pairing.confirmedHere || !pairing.confirmedThere || pairing.sent) return fail(handle);
			if (pairing.scope === "account" && pairing.role !== "initiator") return fail(handle);
			const ids = new Set(items.map((item) => item.id));
			const overridden = Object.keys(credentials);
			if (overridden.some((id) => !ids.has(id))) return fail(handle);
			if (overridden.length > 0 && pairing.scope !== "account") return fail(handle);
			const channel = channelOf(pairing);
			if (pairing.sealing) return fail(handle);
			const now = (deps.now ?? Date.now)();
			// The key checkOwnKey answered last tells nothing new, so it spends no send again.
			const unchecked = overridden.filter((id) => !spent.has(id));
			// Checked before the keys are compared, so a spent connection answers nothing about its key.
			if (
				unchecked.some(
					(id) => recentTypedKeySends(id, now).length >= MAX_TYPED_KEY_SENDS_PER_CONNECTION,
				)
			) {
				return fail(handle);
			}
			for (const id of unchecked) recentTypedKeySends(id, now).push(now);
			pairing.sealing = true;
			try {
				let plaintext: string;
				let lines: PairSendLine[];
				try {
					({ plaintext, lines } = await sendable(items, device, credentials, pairing.scope));
				} catch (err) {
					// Any other refusal before the confirm ends the pairing, and own-key
					// ones after a few, so a page cannot probe a stored secret guess by guess.
					const ownKey = err instanceof PairOwnKeyError;
					if (ownKey) pairing.ownKeyRefusals += 1;
					if (ownKey && pairing.ownKeyRefusals < MAX_OWN_KEY_REFUSALS) throw err;
					pairings.delete(handle);
					// The last own-key refusal must not read as "try another key": the pairing is gone.
					throw ownKey ? new PairRefusedError() : err;
				}
				const recipient = pairing.binding?.responder.handle ?? null;
				if (
					deps.confirmSend &&
					!(await deps.confirmSend({ checkWord: channel.checkWord, recipient, connections: lines }))
				) {
					return null;
				}
				const blob = await channel.seal(plaintext, true);
				pairing.sent = true;
				return blob;
			} finally {
				pairing.sealing = false;
			}
		},

		async checkOwnKey(id, credentials) {
			const stored = await deps.loadConfig(id);
			if (!stored) return false;
			const isOwn = () => {
				const checked = checkPairCredentials(stored, credentials);
				return !checked.ok && checked.problem === "own-key";
			};
			if (await spentOnCheck(id, credentials)) return isOwn();
			const now = (deps.now ?? Date.now)();
			const sends = recentTypedKeySends(id, now);
			// Checked before the keys are compared, so a spent connection answers nothing about its key.
			if (sends.length >= MAX_TYPED_KEY_SENDS_PER_CONNECTION) throw new PairRefusedError();
			if (isOwn()) return true;
			// Only a wrong guess spends a send: the right one ends the guessing, so the bound holds.
			sends.push(now);
			lastCheckedKey.set(id, await keyDigest(credentials));
			return false;
		},

		async testWith(id, credentials) {
			if (!deps.testConfig) throw new PairRefusedError();
			const stored = await deps.loadConfig(id);
			if (!stored) return { ok: false, part: "response", detail: "Not connected on this device" };
			// No own-key check here: an answer that differs for the stored secret would reveal it.
			const config = swapPairCredentials(stored, credentials);
			if (!config) {
				return { ok: false, part: "credentials", detail: "This key does not fit this connection" };
			}
			return deps.testConfig(config);
		},

		async open(handle, blob) {
			const pairing = get(handle);
			const channel = channelOf(pairing);
			let message: ReturnType<typeof decodePairMessage>;
			try {
				const { plaintext, final } = await channel.open(blob);
				message = decodePairMessage(plaintext, final);
			} catch {
				return fail(handle);
			}
			if (message.t === "confirm") {
				pairing.confirmedThere = true;
				return { kind: "confirm" };
			}
			// Connections only after both said the check word matches.
			if (!pairing.confirmedHere || !pairing.confirmedThere || pairing.received) {
				return fail(handle);
			}
			if (pairing.scope === "account" && pairing.role !== "responder") return fail(handle);
			const sender = pairing.scope === "account" ? pairing.binding?.initiator : null;
			if (pairing.scope === "account" && !sender) return fail(handle);
			pairing.received = new Map();
			const items: Extract<PairOpened, { kind: "connections" }>["items"] = [];
			for (const item of message.items) {
				if (!item.ok) {
					items.push(item);
					continue;
				}
				const { connection } = item;
				pairing.received.set(connection.id, connection);
				items.push({
					ok: true,
					connection: {
						id: connection.id,
						kind: connection.kind,
						label: connection.label,
						displayHost: connection.displayHost,
						plainHttp: connection.plainHttp,
						access: connection.access,
						config: withoutCredentials(connection.config),
						scope: pairing.scope,
						// Between two accounts only the relay-attested sender counts, never the payload.
						sharedFrom: sender
							? { userId: sender.userId, connectorId: connection.id, name: null }
							: connection.sharedFrom,
					},
				});
			}
			return { kind: "connections", device: message.device, items };
		},

		async saveReceived(handle, id, { plainHttpConfirmed, remember, saveAs }) {
			const pairing = get(handle);
			const connection = pairing.received?.get(id);
			if (!connection) throw new PairRefusedError();
			if (connection.plainHttp && !plainHttpConfirmed) throw new PairRefusedError();
			// From another account the keys never go under the sender's id: it could be one of hers.
			const savesOwnId =
				pairing.scope === "account"
					? typeof saveAs === "string" && CONNECTOR_ID_PATTERN.test(saveAs) && saveAs !== id
					: saveAs === undefined;
			if (!savesOwnId) throw new PairRefusedError();
			await deps.saveConfig(
				saveAs ?? id,
				{ ...connection.config, plainHttpConfirmed },
				{ remember, shared: pairing.scope === "account" || Boolean(connection.sharedFrom) },
			);
			pairing.received?.delete(id);
		},

		close(handle) {
			pairings.delete(handle);
		},
	};
}
