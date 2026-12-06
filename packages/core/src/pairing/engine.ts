import { type ConnectorConfig, withoutCredentials } from "../connectors";
import type { ConnectorKind } from "../sync";
import { type PairCode, randomCodeText } from "./code";
import {
	connectorDisplayHost,
	decodePairMessage,
	encodeConfirm,
	encodeConnections,
	type PairConnection,
	type PairReceived,
	scrubPairLabel,
} from "./payload";
import {
	newPairKeyPair,
	type PairBinding,
	PairChannel,
	PairRefusedError,
	type PairScope,
	pairKeyCommitment,
} from "./protocol";

/** A received connection as the page sees it: its keys stay with the engine until saved. */
export type PairOffered = {
	id: string;
	kind: ConnectorKind;
	label: string;
	displayHost: string;
	plainHttp: boolean;
	config: ConnectorConfig;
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

export type PairSendItem = { id: string; label: string };

export type PairEngineDeps = {
	/** The full config, with its keys; null when this device has none. */
	loadConfig(id: string): Promise<ConnectorConfig | null>;
	saveConfig(id: string, config: ConnectorConfig, options: { remember: boolean }): Promise<void>;
	/**
	 * Asked right before connections are sealed; the desktop shows its own
	 * dialog here, so a page that was taken over cannot send on its own. Each
	 * label carries the host from the stored config, not from the caller.
	 */
	confirmSend?(input: { checkWord: string; labels: string[] }): Promise<boolean>;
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
	/** Null when the user said no in the send confirmation. */
	sealConnections(
		handle: string,
		input: { items: PairSendItem[]; device: string },
	): Promise<string | null>;
	open(handle: string, blob: string): Promise<PairOpened>;
	/** Saves the keys of one connection opened before; the page writes the row. */
	saveReceived(
		handle: string,
		id: string,
		input: { plainHttpConfirmed: boolean; remember: boolean },
	): Promise<void>;
	close(handle: string): void;
};

// More than one dialog can open twice at most; a page that opens more is refused.
const MAX_OPEN_PAIRINGS = 4;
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
	received: Map<string, PairReceived> | null;
};

export function createPairEngine(deps: PairEngineDeps): PairEngine {
	const pairings = new Map<string, Pairing>();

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
			received: null,
		};
		pairings.set(handle, pairing);
		return { handle, pairing };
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

		async sealConnections(handle, { items, device }) {
			const pairing = get(handle);
			if (!pairing.confirmedHere || !pairing.confirmedThere || pairing.sent) return fail(handle);
			if (pairing.scope === "account" && pairing.role !== "initiator") return fail(handle);
			const channel = channelOf(pairing);
			const connections: PairConnection[] = [];
			for (const item of items) {
				const config = await deps.loadConfig(item.id);
				if (!config) throw new Error(`${item.label} is not connected on this device`);
				connections.push({ id: item.id, kind: config.kind, label: item.label, config });
			}
			const plaintext = encodeConnections(device, connections);
			if (
				deps.confirmSend &&
				!(await deps.confirmSend({
					checkWord: channel.checkWord,
					labels: connections.map((c) => {
						const host = connectorDisplayHost(c.config) ?? c.kind;
						return `${scrubPairLabel(c.label, c.config, host)} (${host})`;
					}),
				}))
			) {
				return null;
			}
			const blob = await channel.seal(plaintext, true);
			pairing.sent = true;
			return blob;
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
						config: withoutCredentials(connection.config),
					},
				});
			}
			return { kind: "connections", device: message.device, items };
		},

		async saveReceived(handle, id, { plainHttpConfirmed, remember }) {
			const connection = get(handle).received?.get(id);
			if (!connection) throw new PairRefusedError();
			if (connection.plainHttp && !plainHttpConfirmed) throw new PairRefusedError();
			await deps.saveConfig(id, { ...connection.config, plainHttpConfirmed }, { remember });
			get(handle).received?.delete(id);
		},

		close(handle) {
			pairings.delete(handle);
		},
	};
}
