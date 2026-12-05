import type { PairOffered } from "@lesefluss/core/pairing";
import type { ConnectorRow } from "../db/schema";

/**
 * What saving a received connection does here. `link`: a row with its id is
 * already synced (the books from it link up); `replace`: this device is set up
 * for it already, so the user confirms the swap first.
 */
export type ReceivePlan =
	| { kind: "new" }
	| { kind: "link"; row: ConnectorRow }
	| { kind: "replace"; row: ConnectorRow; oldHost: string; newHost: string }
	| { kind: "refused"; problem: string };

export function planReceive(
	offered: PairOffered,
	row: ConnectorRow | undefined,
	connectedHere: boolean,
	browserProblem: string | null,
): ReceivePlan {
	if (browserProblem) return { kind: "refused", problem: browserProblem };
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

export type ReceiveResult =
	| { id: string; label: string; ok: true }
	| { id: string; label: string; ok: false; problem: string };

export type ReceiveDeps = {
	rows(): Promise<ConnectorRow[]>;
	connectedHere(id: string): Promise<boolean>;
	browserProblem(offered: PairOffered): string | null;
	saveKeys(id: string, input: { plainHttpConfirmed: boolean; remember: boolean }): Promise<void>;
	putRow(row: ConnectorRow): Promise<void>;
	now(): number;
};

export type ReceiveChoice = {
	offered: PairOffered;
	plainHttpConfirmed: boolean;
	/** The user confirmed swapping this device's setup for the received one. */
	replaceConfirmed: boolean;
};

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
		const row = rows.get(offered.id);
		const plan = planReceive(
			offered,
			row,
			row ? await deps.connectedHere(offered.id) : false,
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
		try {
			await deps.saveKeys(offered.id, { plainHttpConfirmed, remember });
			const now = deps.now();
			await deps.putRow({
				id: offered.id,
				kind: offered.kind,
				label: plan.kind === "new" ? offered.label : plan.row.label,
				displayHost: offered.displayHost,
				plainHttp: offered.plainHttp,
				deleted: false,
				createdAt: plan.kind === "new" ? now : plan.row.createdAt,
				updatedAt: now,
			});
			results.push({ id: offered.id, label: offered.label, ok: true });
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
	const rows = new Map((await deps.rows()).map((row) => [row.id, row]));
	const plans = new Map<string, ReceivePlan>();
	for (const item of offered) {
		const row = rows.get(item.id);
		plans.set(
			item.id,
			planReceive(
				item,
				row,
				row ? await deps.connectedHere(item.id) : false,
				deps.browserProblem(item),
			),
		);
	}
	return plans;
}
