import {
	CONNECTOR_LABEL_MAX,
	CONNECTORS_PUSH_MAX,
	type SyncConnector,
	SyncConnectorSchema,
} from "@lesefluss/core";
import { redactLocator } from "../../utils/redact";
import type { ConnectorRow } from "../db/schema";

export function connectorToSync(row: ConnectorRow): SyncConnector {
	return {
		connectorId: row.id,
		kind: row.kind,
		label: redactLocator(row.label).slice(0, CONNECTOR_LABEL_MAX),
		displayHost: row.displayHost,
		plainHttp: row.plainHttp,
		deleted: row.deleted,
		createdAt: row.createdAt,
		updatedAt: row.updatedAt,
		...(row.sharedBy && row.sharedByConnectorId
			? {
					sharedBy: row.sharedBy,
					sharedByConnectorId: row.sharedByConnectorId,
					sharedByName: row.sharedByName,
				}
			: {}),
	};
}

/**
 * The wishlist rules: a server tombstone removes the local row whatever its
 * stamp, a local tombstone wins over a live server row until it is pushed, and
 * live rows go newest-wins. `deletes` also names the setups this device must
 * forget: the connection was removed on another device.
 */
export function buildConnectorMerge(
	local: ConnectorRow[],
	server: unknown[],
): { upserts: ConnectorRow[]; deletes: string[]; rejected: number } {
	const localById = new Map(local.map((row) => [row.id, row]));
	const upserts: ConnectorRow[] = [];
	const deletes: string[] = [];
	let rejected = 0;
	for (const raw of server) {
		const parsed = SyncConnectorSchema.safeParse(raw);
		if (!parsed.success) {
			rejected++;
			continue;
		}
		const item = parsed.data;
		const mine = localById.get(item.connectorId);
		if (item.deleted) {
			if (mine) deletes.push(item.connectorId);
			continue;
		}
		if (mine?.deleted) continue;
		if (mine && item.updatedAt <= mine.updatedAt) {
			// An older server row still fills in who shared it when this row has no mark.
			if (!mine.sharedBy && item.sharedBy && item.sharedByConnectorId) {
				upserts.push({ ...mine, ...sharedFields(mine, item) });
			}
			continue;
		}
		upserts.push({
			id: item.connectorId,
			kind: item.kind,
			label: item.label,
			displayHost: item.displayHost,
			plainHttp: item.plainHttp,
			deleted: false,
			createdAt: item.createdAt,
			updatedAt: item.updatedAt,
			...sharedFields(mine, item),
		});
	}
	return { upserts, deletes, rejected };
}

/** Who shared it is set once: the local fields win, a server row only fills them in. */
function sharedFields(
	mine: ConnectorRow | undefined,
	item: SyncConnector,
): Pick<ConnectorRow, "sharedBy" | "sharedByConnectorId" | "sharedByName"> {
	if (mine?.sharedBy) {
		return {
			sharedBy: mine.sharedBy,
			sharedByConnectorId: mine.sharedByConnectorId,
			sharedByName: mine.sharedByName,
		};
	}
	if (item.sharedBy && item.sharedByConnectorId) {
		return {
			sharedBy: item.sharedBy,
			sharedByConnectorId: item.sharedByConnectorId,
			sharedByName: item.sharedByName ?? null,
		};
	}
	return { sharedBy: null, sharedByConnectorId: null, sharedByName: null };
}

/** Tombstones included. Invalid rows stay local: one would 400 the whole push. */
export function pushableConnectors(local: ConnectorRow[]) {
	const rows = local.map(connectorToSync);
	const valid = rows.filter((row) => SyncConnectorSchema.safeParse(row).success);
	const connectors =
		valid.length > CONNECTORS_PUSH_MAX
			? [...valid].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, CONNECTORS_PUSH_MAX)
			: valid;
	return { connectors, rejected: rows.length - valid.length };
}
