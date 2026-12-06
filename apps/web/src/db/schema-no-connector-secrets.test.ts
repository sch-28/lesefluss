// @vitest-environment node
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import * as schema from "./schema";

const tables = Object.values(schema as Record<string, unknown>).filter(
	(value): value is PgTable => value instanceof PgTable,
);

/** LESE-270 ac-1: what a connection needs to reach the user's storage has no column to land in. */
describe("the server keeps nothing that reaches the user's storage", () => {
	it("has no column for a key, a password or a storage address", () => {
		const columns = tables.flatMap((table) => {
			const { name, columns } = getTableConfig(table);
			return columns.map((column) => `${name}.${column.name}`);
		});
		expect(columns.length).toBeGreaterThan(50);
		expect(
			columns.filter((c) =>
				/secret|access_key|password|endpoint|catalog_url|bucket|signature|credential|api_key/i.test(
					c,
				),
			),
		).toEqual([]);
	});

	it("keeps a connection by label and host, a book and a collection by path in it", () => {
		const columnsOf = (table: PgTable) => {
			const { name, columns } = getTableConfig(table);
			return columns.map((column) => `${name}.${column.name}`);
		};
		const connectors: PgTable = schema.syncConnectors;
		expect(columnsOf(connectors).sort()).toEqual([
			"sync_connectors.connector_id",
			"sync_connectors.created_at",
			"sync_connectors.deleted",
			"sync_connectors.display_host",
			"sync_connectors.kind",
			"sync_connectors.label",
			"sync_connectors.plain_http",
			"sync_connectors.shared_by",
			"sync_connectors.shared_by_connector_id",
			"sync_connectors.shared_by_name",
			"sync_connectors.updated_at",
			"sync_connectors.user_id",
		]);
		expect(
			tables
				.filter((table) => table !== connectors)
				.flatMap(columnsOf)
				.filter((c) => /connector|source_path/.test(c))
				.sort(),
		).toEqual([
			"sync_books.source_connector_id",
			"sync_books.source_path",
			"sync_collections.source_connector_id",
			"sync_collections.source_path",
		]);
	});
});
