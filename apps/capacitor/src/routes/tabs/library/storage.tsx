import { CONNECTOR_ID_PATTERN } from "@lesefluss/core";
import { createFileRoute } from "@tanstack/react-router";
import StorageBrowserPage from "@/pages/library/storage-browser";

/** `into`: the collection the imported books join, when the import started from one. */
export type StorageSearch = { connection?: string; into?: string };

export const Route = createFileRoute("/tabs/library/storage")({
	validateSearch: (search: Record<string, unknown>): StorageSearch => ({
		...(typeof search.connection === "string" && CONNECTOR_ID_PATTERN.test(search.connection)
			? { connection: search.connection }
			: {}),
		...(typeof search.into === "string" && search.into !== "" ? { into: search.into } : {}),
	}),
	component: StorageRoute,
});

function StorageRoute() {
	const { connection, into } = Route.useSearch();
	return (
		<StorageBrowserPage
			key={connection ?? "list"}
			connectionId={connection}
			intoCollectionId={into}
		/>
	);
}
