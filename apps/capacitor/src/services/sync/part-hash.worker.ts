import { createSha256, type Sha256Hasher } from "../originals/paths";

/**
 * Without `stream`, the bytes are one whole part and get an answer. A stream
 * feeds one file in order: `update` gets an empty answer only with `ack`,
 * `digest` ends it with the hash of everything fed since the last `digest`.
 */
export type PartHashRequest = {
	id: number;
	bytes: ArrayBuffer;
	stream?: "update" | "digest";
	ack?: boolean;
};
export type PartHashResponse = { id: number; hex: string };

/** The worker's state machine, apart from `self` so a test can drive it. */
export function createHashResponder(): (request: PartHashRequest) => PartHashResponse | null {
	let open: Sha256Hasher | null = null;
	return ({ id, bytes, stream, ack }) => {
		if (!stream) {
			const hasher = createSha256();
			hasher.update(new Uint8Array(bytes));
			return { id, hex: hasher.hex() };
		}
		open ??= createSha256();
		open.update(new Uint8Array(bytes));
		if (stream === "update") return ack ? { id, hex: "" } : null;
		const hex = open.hex();
		open = null;
		return { id, hex };
	};
}

if (typeof self !== "undefined" && typeof window === "undefined") {
	const respond = createHashResponder();
	self.onmessage = (event: MessageEvent<PartHashRequest>) => {
		const response = respond(event.data);
		if (response) self.postMessage(response);
	};
}
