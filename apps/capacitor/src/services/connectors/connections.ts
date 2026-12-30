import { CONNECTOR_LABEL_MAX, type ConnectorKind, isConnectorDisplayHost } from "@lesefluss/core";
import { checkAddress, displayHostOf, isS3PathStyle } from "@lesefluss/core/connectors";
import { randomSessionId } from "../../utils/random-id";
import { MIN_SECRET_LENGTH, redactLocator } from "../../utils/redact";
import { queries } from "../db/queries";
import type { Book, ConnectorRow } from "../db/schema";
import { getDesktopBridge } from "../desktop";
import { isPageBook } from "../page-books";
import { serverNow } from "../sync/server-clock";
import { testOpds } from "./opds";
import { placeConnectionOf } from "./place-binding";
import { stopImports } from "./running-imports";
import { checkS3Fields, testS3 } from "./s3";
import {
	deleteConnectorConfig,
	hasConnectorConfig,
	keysRememberedHere,
	loadConnectorConfig,
	saveConnectorConfig,
	secretsOf,
} from "./secrets";
import type { ConnectorConfig, DraftProblem, TestResult } from "./types";
import { browserProblem, IN_BROWSER, testS3InBrowser } from "./web-connections";
import { writeAccess } from "./write-access";

export function addressOf(config: ConnectorConfig): string {
	return config.kind === "s3" ? config.endpoint : config.catalogUrl;
}

/** Whether the address is plain http, which needs the user's confirmation before anything is sent. */
export function isPlainHttp(config: ConnectorConfig): boolean {
	const address = checkAddress(addressOf(config));
	return address.ok && address.plainHttp;
}

/** What keeps the draft from being tested or saved, or null. */
export function draftProblem(config: ConnectorConfig, inBrowser = IN_BROWSER): DraftProblem | null {
	if (inBrowser) {
		const problem = browserProblem(config);
		if (problem) return problem;
	}
	if (config.kind === "s3") {
		const problem = checkS3Fields(config);
		if (problem) return problem;
	} else {
		const address = checkAddress(config.catalogUrl);
		if (!address.ok) return { part: "address", detail: address.reason, field: "catalogUrl" };
		if (config.password && !config.username) {
			return {
				part: "credentials",
				detail: "Enter the name that goes with the password",
				field: "username",
			};
		}
	}
	if (isPlainHttp(config) && !config.plainHttpConfirmed) {
		return { part: "address", detail: "Confirm sending over plain http first" };
	}
	return null;
}

/** Never throws: whatever goes wrong comes back as a failed test the sheet can show. */
export async function testConnection(config: ConnectorConfig): Promise<TestResult> {
	const problem = draftProblem(config);
	if (problem) return { ok: false, part: problem.part, detail: problem.detail };
	try {
		if (config.kind === "opds") return await testOpds(config);
		return await (IN_BROWSER ? testS3InBrowser(config) : testS3(config));
	} catch (err) {
		const reason = err instanceof Error && err.message ? err.message : "unknown error";
		return { ok: false, part: "response", detail: `The test failed: ${reason}` };
	}
}

/** Tests a saved connection with the keys this device holds for it. */
export async function testSavedConnection(id: string): Promise<TestResult> {
	const config = await loadConnectorConfig(id);
	if (!config) return { ok: false, part: "credentials", detail: "Not connected on this device" };
	if (!getDesktopBridge()) return testConnection(config);
	try {
		if (config.kind === "opds") return await testOpds(config, { id });
		return await testS3(config, new Date(), false, { id });
	} catch (err) {
		const reason = err instanceof Error && err.message ? err.message : "unknown error";
		return { ok: false, part: "response", detail: `The test failed: ${reason}` };
	}
}

function displayHost(config: ConnectorConfig): string {
	const address = checkAddress(addressOf(config));
	if (!address.ok) throw new Error(address.reason);
	const host = displayHostOf(
		config.kind === "s3" && !isS3PathStyle(config)
			? new URL(`${address.url.protocol}//${config.bucket}.${address.url.host}`)
			: address.url,
	);
	if (!isConnectorDisplayHost(host)) throw new Error("This address cannot be shown");
	return host;
}

/** The label as it syncs: never empty, never longer than the sync takes, never a credential. */
export function connectionLabel(label: string, config: ConnectorConfig): string {
	let text = label.trim();
	for (const secret of secretsOf(config)) {
		if (secret.length >= MIN_SECRET_LENGTH) text = text.split(secret).join("");
	}
	const cleaned = redactLocator(text).slice(0, CONNECTOR_LABEL_MAX).trim();
	return cleaned || displayHost(config).slice(0, CONNECTOR_LABEL_MAX);
}

/**
 * Keys go to the secure store first, so a row never says "connected" for a
 * setup that is not there. `existingId` sets up on this device a connection
 * another device added. `remember`: on the web build, keep the keys past the tab.
 */
export async function saveConnection(input: {
	config: ConnectorConfig;
	label: string;
	existingId?: string;
	remember?: boolean;
}): Promise<ConnectorRow> {
	const problem = draftProblem(input.config);
	if (problem) throw new Error(problem.detail);
	const id = input.existingId ?? randomSessionId();
	const now = serverNow();
	const existing = input.existingId
		? (await queries.getAllConnectorsForSync()).find((row) => row.id === input.existingId)
		: undefined;
	if (input.existingId && (!existing || existing.deleted)) {
		throw new Error("This connection was removed");
	}
	if (existing && existing.kind !== input.config.kind) {
		throw new Error("This connection is of another type");
	}
	const row: ConnectorRow = {
		id,
		kind: input.config.kind,
		label: connectionLabel(input.label, input.config),
		displayHost: displayHost(input.config),
		plainHttp: isPlainHttp(input.config),
		deleted: false,
		createdAt: existing?.createdAt ?? now,
		updatedAt: now,
		sharedBy: existing?.sharedBy ?? null,
		sharedByConnectorId: existing?.sharedByConnectorId ?? null,
		sharedByName: existing?.sharedByName ?? null,
	};
	await saveConnectorConfig(id, input.config, { remember: input.remember });
	writeAccess.set(id, "untested");
	await queries.putConnector(row);
	return row;
}

export type Connection = ConnectorRow & { connectedHere: boolean; keysRemembered: boolean };

/** "Connected here" means this device's secure store holds the setup; a synced row alone does not. */
export async function listConnections(): Promise<Connection[]> {
	const rows = await queries.getConnectors();
	return Promise.all(
		rows.map(async (row) => {
			const connectedHere = await hasConnectorConfig(row.id);
			return {
				...row,
				connectedHere,
				keysRemembered: connectedHere && (await keysRememberedHere(row.id)),
			};
		}),
	);
}

/** Drops this device's keys only: the connection stays, "not connected here", on every device. */
export async function forgetConnectionKeys(id: string): Promise<void> {
	await deleteConnectorConfig(id);
	writeAccess.set(id, "untested");
}

type ConnectionBook = Pick<
	Book,
	"id" | "filePath" | "positionUnit" | "deleted" | "sourceConnectorId" | "sourcePath"
> &
	Partial<Pick<Book, "isCopy" | "copyConnectorId" | "copyPath" | "copyOwnerId">>;

/**
 * The books that came from a connection, and those of them that only stream
 * from it: page books with no copy on this device, which no longer open once
 * it is gone. A text book keeps its words in the library and stays readable.
 * `copies`: a received connection's storage copies of its sharer's books. They
 * are the sharer's, never removed with it, and go back to Needs access.
 */
export function connectionBooks<B extends ConnectionBook>(
	connection: { id: string; sharedBy?: string | null; sharedByConnectorId?: string | null },
	books: readonly B[],
): { fromIt: B[]; notDownloaded: B[]; copies: B[] } {
	const through = books.filter((b) => !b.deleted && !!placeConnectionOf(b, [connection]));
	const fromIt = through.filter((b) => !b.isCopy);
	return {
		fromIt,
		notDownloaded: fromIt.filter((b) => isPageBook(b) && !b.filePath && !!b.sourcePath),
		copies: through.filter((b) => b.isCopy),
	};
}

/** Forgets the keys on this device and removes the connection everywhere; the user's storage is never touched. */
export async function removeConnection(id: string): Promise<void> {
	await stopImports(id);
	await deleteConnectorConfig(id);
	writeAccess.set(id, "untested");
	await queries.tombstoneConnector(id);
}

export const CONNECTOR_KIND_LABEL: Record<ConnectorKind, string> = {
	s3: "S3",
	opds: "OPDS",
};
