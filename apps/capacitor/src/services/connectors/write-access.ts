import { writeTestKey } from "@lesefluss/core/connectors";
import { perBookChoice } from "../per-book-choice";
import { ConnectorHttpError, describeHttpError } from "./connector-http";
import { connectorWrite } from "./connector-write";
import { loadConnectorConfig } from "./secrets";
import type { TestResult } from "./types";

export const WRITE_ACCESS = ["untested", "store-and-remove", "store-only", "read-only"] as const;
export type WriteAccess = (typeof WRITE_ACCESS)[number];

/** What the storing test found, kept on this device only: another device may hold other keys. */
export const writeAccess = perBookChoice<WriteAccess>("connector-write", WRITE_ACCESS, "untested");

export const WRITE_ACCESS_TEXT: Record<Exclude<WriteAccess, "untested">, string> = {
	"store-and-remove": "Can store books here",
	"store-only": "Can store, can't remove",
	"read-only": "Read only",
};

/** Why an untested connection can't take books yet; one wording wherever it shows. */
export const STORING_TEST_FIRST = 'Run "Test storing books" from its ⋯ menu in Your storage first.';

export type WriteProbe =
	| { ok: true; access: Exclude<WriteAccess, "untested"> }
	| (Extract<TestResult, { ok: false }> & { corsWrite?: boolean });

const PROBE_BYTES = new TextEncoder().encode("Lesefluss checks it may store books here.\n");

/** A connection books can move into: her own S3 storage, set up here, whose storing test passed. */
export function canStoreBooks(
	connection: { kind: string; sharedBy: string | null; connectedHere: boolean },
	access: WriteAccess,
): boolean {
	return (
		connection.kind === "s3" &&
		!connection.sharedBy &&
		connection.connectedHere &&
		(access === "store-and-remove" || access === "store-only")
	);
}

/** S3 answers 403 for a wrong signature or a skewed clock too; only AccessDenied is about the key. */
function deniedByKey(answer: { status: number; body: string }): boolean {
	if (answer.status !== 403) return false;
	const code = /<Code>([^<]*)<\/Code>/.exec(answer.body)?.[1];
	return code === undefined || code === "AccessDenied";
}

function answeredWith(answer: { status: number; body: string }, step: string): WriteProbe {
	const code = /<Code>([^<]*)<\/Code>/.exec(answer.body)?.[1];
	return {
		ok: false,
		part: "response",
		detail: `The storage answered ${answer.status}${code ? ` (${code})` : ""} when ${step}`,
	};
}

const succeeded = (status: number) => status >= 200 && status <= 299;

/**
 * Stores a small file in the connection's folder and removes it again. Only
 * an answer about the key changes the result; a failure that says nothing
 * about it (no answer, a hidden one, another error) keeps the earlier one.
 */
export async function probeWriteAccess(connection: {
	id: string;
	displayHost: string;
}): Promise<WriteProbe> {
	const config = await loadConnectorConfig(connection.id);
	if (!config || config.kind !== "s3")
		return { ok: false, part: "credentials", detail: "Not connected on this device" };
	const key = writeTestKey(config.prefix);
	const finish = (access: Exclude<WriteAccess, "untested">): WriteProbe => {
		writeAccess.set(connection.id, access);
		return { ok: true, access };
	};
	try {
		const store = (ifNoneMatch?: true) =>
			connectorWrite(
				connection.id,
				{ op: "putObject", key, size: PROBE_BYTES.byteLength, ...(ifNoneMatch && { ifNoneMatch }) },
				{ bytes: PROBE_BYTES },
			);
		// Sent as moves send it, so a CORS rule without if-none-match fails here, not at the first move.
		let put = await store(true);
		// 412: an earlier test file stayed (a store-only key); 501: moves write plainly there too.
		if (put.status === 412 || put.status === 501) put = await store();
		if (deniedByKey(put)) return finish("read-only");
		if (!succeeded(put.status)) return answeredWith(put, "storing a test file");
		const removed = await connectorWrite(connection.id, { op: "deleteObject", key }, null);
		if (succeeded(removed.status)) return finish("store-and-remove");
		if (deniedByKey(removed)) return finish("store-only");
		return answeredWith(removed, "removing the test file");
	} catch (err) {
		if (err instanceof ConnectorHttpError && err.kind === "cors")
			return {
				ok: false,
				part: "cors",
				detail: `No readable answer from ${connection.displayHost}: unreachable, or its CORS rule does not allow storing (PUT, POST, DELETE) from this app`,
				corsWrite: true,
			};
		const failed = describeHttpError(err, connection.displayHost);
		return failed.ok ? { ok: false, part: "response", detail: "The test failed" } : failed;
	}
}
