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
} from "../sync";
import { PAIR_MAX_PLAINTEXT_BYTES, PairRefusedError } from "./protocol";

export const PAIR_MAX_CONNECTIONS = 20;
const DEVICE_NAME_MAX = 40;
// Shorter credentials are not worth scrubbing from a label: they would match ordinary words.
const SCRUB_MIN_LENGTH = 6;

export type PairConnection = {
	id: string;
	kind: ConnectorKind;
	label: string;
	config: ConnectorConfig;
};

/** What the receiving side shows and saves; the config never says plain http is confirmed. */
export type PairReceived = PairConnection & { displayHost: string; plainHttp: boolean };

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

/** A label never carries one of the connection's own credentials; empty falls back to the host. */
export function scrubPairLabel(
	label: string,
	config: ConnectorConfig,
	displayHost: string,
): string {
	let text = label;
	for (const secret of credentialsOf(config)) {
		if (secret.length >= SCRUB_MIN_LENGTH) text = text.split(secret).join("");
	}
	return plainText(text, CONNECTOR_LABEL_MAX) || displayHost.slice(0, CONNECTOR_LABEL_MAX);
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
		connections: connections.map(({ id, kind, label, config }) => ({
			id,
			kind,
			label,
			config: { ...config, plainHttpConfirmed: false },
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
	const address = checkAddress(config.kind === "s3" ? config.endpoint : config.catalogUrl);
	return {
		ok: true,
		connection: {
			id,
			kind: config.kind,
			label: scrubPairLabel(sentLabel, config, displayHost),
			config,
			displayHost,
			plainHttp: address.ok && address.plainHttp,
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
