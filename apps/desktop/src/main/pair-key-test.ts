import {
	type ConnectorConfig,
	describeOpdsStatus,
	describeS3List,
	OPDS_ACCEPT,
	s3ListUrl,
} from "../../../../packages/core/src/connectors";
import type { PairKeyTest } from "../../../../packages/core/src/pairing";
import type { ConnectorHttp } from "./connector-http";

// No page's webContents has this id, so its streams never mix with a page's.
const OWNER = -1;
const MAX_BODY_BYTES = 64 * 1024;

type Http = Pick<ConnectorHttp, "open" | "read" | "cancel">;

let streamCount = 0;

async function readText(http: Http, stream: string): Promise<string> {
	const parts: Uint8Array[] = [];
	let size = 0;
	for (;;) {
		const part = await http.read(OWNER, stream);
		if (!part) break;
		parts.push(part);
		size += part.byteLength;
		if (size >= MAX_BODY_BYTES) {
			http.cancel(OWNER, stream);
			break;
		}
	}
	const whole = new Uint8Array(size);
	let at = 0;
	for (const part of parts) {
		whole.set(part, at);
		at += part.byteLength;
	}
	return new TextDecoder().decode(whole);
}

function describeKeyTest(config: ConnectorConfig, status: number, body: string): PairKeyTest {
	const known =
		config.kind === "s3"
			? describeS3List(status, body, config)
			: (describeOpdsStatus(status, config) ?? { ok: true, detail: "Can read the catalog" });
	return known
		? { ok: known.ok, detail: known.detail }
		: { ok: false, detail: `Unexpected answer (${status})` };
}

/**
 * The connection test for a different key, run in main: the same single
 * listing or catalog request a draft test may make, so the page never holds
 * the stored connection with the key.
 */
export function createPairKeyTest(http: Http) {
	return async (config: ConnectorConfig): Promise<PairKeyTest> => {
		streamCount += 1;
		const stream = `pair-key-test-${streamCount}`;
		const url = config.kind === "s3" ? s3ListUrl(config) : config.catalogUrl.trim();
		try {
			const head = await http.open(OWNER, {
				stream,
				connection: { draft: config },
				url,
				method: "GET",
				kind: "text",
				accept: config.kind === "opds" ? OPDS_ACCEPT : null,
				range: null,
				maxBytes: MAX_BODY_BYTES,
			});
			const body = head.hasBody ? await readText(http, stream) : "";
			return describeKeyTest(config, head.status, body);
		} catch {
			http.cancel(OWNER, stream);
			return { ok: false, detail: `No answer from ${new URL(url).host}` };
		}
	};
}
