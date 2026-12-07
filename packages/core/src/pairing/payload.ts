import {
	type ConnectorConfig,
	checkAddress,
	displayHostOf,
	isS3PathStyle,
	parseConnectorConfig,
} from "../connectors";
import {
	CONNECTOR_ID_PATTERN,
	CONNECTOR_KINDS,
	CONNECTOR_LABEL_MAX,
	type ConnectorKind,
	isConnectorDisplayHost,
	SHARED_BY_NAME_MAX,
} from "../sync";
import { PAIR_MAX_PLAINTEXT_BYTES, PairRefusedError } from "./protocol";

export const PAIR_MAX_CONNECTIONS = 20;
const DEVICE_NAME_MAX = 40;
// Shorter credentials are not worth scrubbing from a label: they would match ordinary words.
const SCRUB_MIN_LENGTH = 6;

/** Informational: whether the sender sent the key it uses itself, or one typed in for the receiver. */
export type PairAccess = "own-key" | "other-key";

/** The account a connection was received from, and that account's own id for it. */
export type PairSharedFrom = { userId: string; connectorId: string; name: string | null };

export type PairConnection = {
	id: string;
	kind: ConnectorKind;
	label: string;
	access: PairAccess;
	config: ConnectorConfig;
	/** Only between one account's devices: a connection she received goes on marked as received. */
	sharedFrom?: PairSharedFrom;
};

/** What the receiving side shows and saves; the config never says plain http is confirmed. */
export type PairReceived = Omit<PairConnection, "sharedFrom"> & {
	displayHost: string;
	plainHttp: boolean;
	sharedFrom: PairSharedFrom | null;
};

export type PairReceivedItem =
	| { ok: true; connection: PairReceived }
	| { ok: false; label: string; problem: string };

export type PairMessage =
	| { t: "confirm" }
	| { t: "connections"; device: string; items: PairReceivedItem[] };

const encoder = new TextEncoder();

/** Host and port as the synced row shows it, with an S3 bucket's own host. */
export function connectorDisplayHost(config: ConnectorConfig): string | null {
	const address = checkAddress(config.kind === "s3" ? config.endpoint : config.catalogUrl);
	if (!address.ok) return null;
	const host = displayHostOf(
		config.kind === "s3" && !isS3PathStyle(config)
			? new URL(`${address.url.protocol}//${config.bucket}.${address.url.host}`)
			: address.url,
	);
	return isConnectorDisplayHost(host) ? host : null;
}

function credentialsOf(config: ConnectorConfig): string[] {
	return config.kind === "s3"
		? [config.accessKeyId, config.secretAccessKey]
		: [config.username, config.password];
}

function plainText(raw: string, max: number): string {
	// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it removes
	const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;
	return raw.replace(CONTROL, "").trim().slice(0, max).trim();
}

/** A sender's display name as a received connection keeps it; null when nothing is left. */
export function pairSharedName(raw: unknown): string | null {
	return typeof raw === "string" ? plainText(raw, SHARED_BY_NAME_MAX) || null : null;
}

const SHARED_BY_USER_ID = /^[A-Za-z0-9_-]{1,64}$/;

function sharedFromOf(raw: unknown): PairSharedFrom | null | undefined {
	if (raw === undefined || raw === null) return null;
	const { userId, connectorId, name } = raw as Record<string, unknown>;
	if (typeof userId !== "string" || !SHARED_BY_USER_ID.test(userId)) return undefined;
	if (typeof connectorId !== "string" || !CONNECTOR_ID_PATTERN.test(connectorId)) return undefined;
	return { userId, connectorId, name: pairSharedName(name) };
}

/**
 * A label never carries a credential of any config it is sent with (with a
 * different key: the stored one and the sent one); empty falls back to the host.
 */
export function scrubPairLabel(
	label: string,
	configs: readonly ConnectorConfig[],
	displayHost: string,
): string {
	let text = label;
	for (const secret of configs.flatMap(credentialsOf)) {
		if (secret.length >= SCRUB_MIN_LENGTH) text = text.split(secret).join("");
	}
	return plainText(text, CONNECTOR_LABEL_MAX) || displayHost.slice(0, CONNECTOR_LABEL_MAX);
}

/** A different key typed in for the receiver: S3 keys, or an OPDS name and password. */
export type PairCredentials =
	| { accessKeyId: string; secretAccessKey: string }
	| { username: string; password: string };

const isText = (value: unknown): value is string => typeof value === "string";

/** The stored connection with the typed key in place of its own; null when the key's shape does not fit. */
export function swapPairCredentials(
	stored: ConnectorConfig,
	credentials: PairCredentials,
): ConnectorConfig | null {
	const given = credentials as Partial<Record<string, unknown>>;
	if (stored.kind === "s3") {
		const { accessKeyId, secretAccessKey } = given;
		if (!isText(accessKeyId) || !isText(secretAccessKey) || !accessKeyId.trim()) return null;
		return parseConnectorConfig({ ...stored, accessKeyId, secretAccessKey });
	}
	const { username, password } = given;
	if (!isText(username) || !isText(password)) return null;
	return parseConnectorConfig({ ...stored, username, password });
}

export type PairKeyCheck =
	| { ok: true; config: ConnectorConfig }
	| { ok: false; problem: "does-not-fit" | "own-key" };

/** As `swapPairCredentials`, and refused as `own-key` when any stored secret would still go out. */
export function checkPairCredentials(
	stored: ConnectorConfig,
	credentials: PairCredentials,
): PairKeyCheck {
	const swapped = swapPairCredentials(stored, credentials);
	if (!swapped) return { ok: false, problem: "does-not-fit" };
	if (stored.kind === "s3" && swapped.kind === "s3") {
		if (swapped.accessKeyId.trim() === stored.accessKeyId.trim()) {
			return { ok: false, problem: "own-key" };
		}
		if (swapped.secretAccessKey === stored.secretAccessKey) {
			return { ok: false, problem: "own-key" };
		}
	}
	if (stored.kind === "opds" && swapped.kind === "opds") {
		if (stored.password && swapped.password === stored.password) {
			return { ok: false, problem: "own-key" };
		}
		if (swapped.username === stored.username && swapped.password === stored.password) {
			return { ok: false, problem: "own-key" };
		}
	}
	return { ok: true, config: swapped };
}

export function encodeConfirm(): string {
	return JSON.stringify({ t: "confirm" });
}

/** One message with every connection: a send arrives whole or not at all. */
export function encodeConnections(device: string, connections: PairConnection[]): string {
	if (connections.length === 0 || connections.length > PAIR_MAX_CONNECTIONS) {
		throw new Error("Pick between 1 and 20 connections");
	}
	const text = JSON.stringify({
		t: "connections",
		device: plainText(device, DEVICE_NAME_MAX),
		connections: connections.map(({ id, kind, label, access, config, sharedFrom }) => ({
			id,
			kind,
			label,
			access,
			config: { ...config, plainHttpConfirmed: false },
			...(sharedFrom ? { sharedFrom } : {}),
		})),
	});
	if (encoder.encode(text).length > PAIR_MAX_PLAINTEXT_BYTES) {
		throw new Error("These connections are too large to send at once");
	}
	return text;
}

function receiveOne(value: unknown, seen: Set<string>): PairReceivedItem {
	const raw = (value ?? {}) as Record<string, unknown>;
	const sentLabel = typeof raw.label === "string" ? plainText(raw.label, CONNECTOR_LABEL_MAX) : "";
	const refuse = (problem: string): PairReceivedItem => ({
		ok: false,
		label: sentLabel || "A connection",
		problem,
	});
	const { id, kind } = raw;
	if (typeof id !== "string" || !CONNECTOR_ID_PATTERN.test(id))
		return refuse("Its id is not valid");
	if (seen.has(id)) return refuse("It was sent twice");
	seen.add(id);
	if (!CONNECTOR_KINDS.includes(kind as ConnectorKind)) return refuse("Its type is unknown");
	const parsed = parseConnectorConfig(raw.config);
	if (!parsed || parsed.kind !== kind) return refuse("Its address or keys are not valid");
	const config: ConnectorConfig = { ...parsed, plainHttpConfirmed: false };
	const displayHost = connectorDisplayHost(config);
	if (!displayHost) return refuse("Its address cannot be shown");
	const sharedFrom = sharedFromOf(raw.sharedFrom);
	if (sharedFrom === undefined) return refuse("Who shared it is not valid");
	const address = checkAddress(config.kind === "s3" ? config.endpoint : config.catalogUrl);
	return {
		ok: true,
		connection: {
			id,
			kind: config.kind,
			label: scrubPairLabel(sentLabel, [config], displayHost),
			// A sender before LESE-368 only ever sent its own key.
			access: raw.access === "other-key" ? "other-key" : "own-key",
			config,
			displayHost,
			plainHttp: address.ok && address.plainHttp,
			sharedFrom,
		},
	};
}

/**
 * The opened plaintext as a message. Anything off in its frame refuses the
 * whole message; one bad connection is reported and the others still come.
 */
export function decodePairMessage(plaintext: string, final: boolean): PairMessage {
	let value: unknown;
	try {
		value = JSON.parse(plaintext);
	} catch {
		throw new PairRefusedError();
	}
	const message = (value ?? {}) as Record<string, unknown>;
	if (message.t === "confirm" && !final) return { t: "confirm" };
	if (message.t !== "connections" || !final) throw new PairRefusedError();
	const { connections } = message;
	if (
		!Array.isArray(connections) ||
		connections.length === 0 ||
		connections.length > PAIR_MAX_CONNECTIONS
	) {
		throw new PairRefusedError();
	}
	const device =
		typeof message.device === "string" ? plainText(message.device, DEVICE_NAME_MAX) : "";
	const seen = new Set<string>();
	return {
		t: "connections",
		device: device || "Another device",
		items: connections.map((item) => receiveOne(item, seen)),
	};
}
