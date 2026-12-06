import { type PairOffered, pairSharedName } from "@lesefluss/core/pairing";
import { randomSessionId } from "../../utils/random-id";
import type { ConnectorRow } from "../db/schema";

/**
 * What saving a received connection does here. `link`: a row for it is
 * already synced (the books from it link up); `replace`: this device is set up
 * for it already, so the user confirms the swap first.
 */
export type ReceivePlan =
	| { kind: "new" }
	| { kind: "link"; row: ConnectorRow }
	| { kind: "replace"; row: ConnectorRow; oldHost: string; newHost: string }
	| { kind: "refused"; problem: string };

export const replaceText = ({ oldHost, newHost }: { oldHost: string; newHost: string }) =>
	oldHost === newHost
		? `Same address (${newHost}), only the key changes`
		: `Now ${oldHost}, then ${newHost}`;

/**
 * The row a received connection lands on. From another account: her live row
 * from the same sender and the sender's same connection, never one of her own
 * by id; a removed one is not matched, so it can be received again.
 */
export function rowFor(offered: PairOffered, rows: ConnectorRow[]): ConnectorRow | undefined {
	if (offered.scope !== "account") return rows.find((row) => row.id === offered.id);
	const from = offered.sharedFrom;
	if (!from) return undefined;
	return rows.find(
		(row) =>
			!row.deleted && row.sharedBy === from.userId && row.sharedByConnectorId === from.connectorId,
	);
}

export function planReceive(
	offered: PairOffered,
	row: ConnectorRow | undefined,
	connectedHere: boolean,
	browserProblem: string | null,
): ReceivePlan {
	if (browserProblem) return { kind: "refused", problem: browserProblem };
	if (offered.scope === "account" && !offered.sharedFrom) {
		return { kind: "refused", problem: "Who shared it is not known" };
	}
	if (!row) return { kind: "new" };
	if (row.deleted)
		return { kind: "refused", problem: "You removed this connection; it stays removed" };
	if (row.kind !== offered.kind) {
		return { kind: "refused", problem: "Another kind of connection already has its id" };
	}
	if (connectedHere) {
		return { kind: "replace", row, oldHost: row.displayHost, newHost: offered.displayHost };
	}
	return { kind: "link", row };
}

/** `id`: where it was saved here, which differs from the sent id for one from another account. */
export type ReceiveResult =
	| { id: string; label: string; ok: true }
	| { id: string; label: string; ok: false; problem: string };

export type ReceiveDeps = {
	rows(): Promise<ConnectorRow[]>;
	connectedHere(id: string): Promise<boolean>;
	browserProblem(offered: PairOffered): string | null;
	/** `saveAs`: the id the keys go under here, when it is not the sent one. */
	saveKeys(
		id: string,
		input: { plainHttpConfirmed: boolean; remember: boolean; saveAs?: string },
	): Promise<void>;
	putRow(row: ConnectorRow): Promise<void>;
	now(): number;
	/** The sender's name as the relay gave it, for a connection from another account. */
	senderName?: string | null;
};

export type ReceiveChoice = {
	offered: PairOffered;
	plainHttpConfirmed: boolean;
	/** The user confirmed swapping this device's setup for the received one. */
	replaceConfirmed: boolean;
};

type SharedFields = Pick<ConnectorRow, "sharedBy" | "sharedByConnectorId" | "sharedByName">;

function sharedFieldsOf(offered: PairOffered, senderName: string | null | undefined): SharedFields {
	const from = offered.sharedFrom;
	if (!from) return { sharedBy: null, sharedByConnectorId: null, sharedByName: null };
	return {
		sharedBy: from.userId,
		sharedByConnectorId: from.connectorId,
		sharedByName: offered.scope === "account" ? pairSharedName(senderName) : from.name,
	};
}

function unusedId(rows: Map<string, ConnectorRow>, sentId: string): string {
	let id = randomSessionId();
	while (rows.has(id) || id === sentId) id = randomSessionId();
	return id;
}

/**
 * Saves each chosen connection on its own: keys first, then the row, so a row
 * never says "connected" for keys that are not there. Every choice gets a result.
 */
export async function saveReceived(
	choices: ReceiveChoice[],
	remember: boolean,
	deps: ReceiveDeps,
): Promise<ReceiveResult[]> {
	const rows = new Map((await deps.rows()).map((row) => [row.id, row]));
	const results: ReceiveResult[] = [];
	for (const { offered, plainHttpConfirmed, replaceConfirmed } of choices) {
		const refuse = (problem: string) =>
			results.push({ id: offered.id, label: offered.label, ok: false, problem });
		const row = rowFor(offered, [...rows.values()]);
		const plan = planReceive(
			offered,
			row,
			row ? await deps.connectedHere(row.id) : false,
			deps.browserProblem(offered),
		);
		if (plan.kind === "refused") {
			refuse(plan.problem);
			continue;
		}
		if (plan.kind === "replace" && !replaceConfirmed) {
			refuse("Kept the setup this device has");
			continue;
		}
		if (offered.plainHttp && !plainHttpConfirmed) {
			refuse("Not saved: plain http was not confirmed");
			continue;
		}
		// From another account a connection never takes the sender's id: it could be one of hers.
		const fromAccount = offered.scope === "account";
		const id =
			plan.kind !== "new" ? plan.row.id : fromAccount ? unusedId(rows, offered.id) : offered.id;
		try {
			await deps.saveKeys(offered.id, {
				plainHttpConfirmed,
				remember,
				...(fromAccount ? { saveAs: id } : {}),
			});
			const now = deps.now();
			const saved: ConnectorRow = {
				id,
				kind: offered.kind,
				label: plan.kind === "new" ? offered.label : plan.row.label,
				displayHost: offered.displayHost,
				plainHttp: offered.plainHttp,
				deleted: false,
				createdAt: plan.kind === "new" ? now : plan.row.createdAt,
				updatedAt: now,
				...sharedFieldsOf(offered, deps.senderName),
			};
			await deps.putRow(saved);
			rows.set(id, saved);
			results.push({ id, label: offered.label, ok: true });
		} catch (err) {
			refuse(err instanceof Error && err.message ? err.message : "It could not be saved");
		}
	}
	return results;
}

/** The plan for each offered connection, for the review before anything is saved. */
export async function planAll(
	offered: PairOffered[],
	deps: Pick<ReceiveDeps, "rows" | "connectedHere" | "browserProblem">,
): Promise<Map<string, ReceivePlan>> {
	const rows = await deps.rows();
	const plans = new Map<string, ReceivePlan>();
	for (const item of offered) {
		const row = rowFor(item, rows);
		plans.set(
			item.id,
			planReceive(
				item,
				row,
				row ? await deps.connectedHere(row.id) : false,
				deps.browserProblem(item),
			),
		);
	}
	return plans;
}
