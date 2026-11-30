import { CONNECTOR_ID_PATTERN } from "@lesefluss/core";
import { createFileRoute } from "@tanstack/react-router";
import StorageBrowserPage from "@/pages/library/storage-browser";

export const Route = createFileRoute("/tabs/library/storage")({
	validateSearch: (search: Record<string, unknown>): { connection?: string } =>
		typeof search.connection === "string" && CONNECTOR_ID_PATTERN.test(search.connection)
			? { connection: search.connection }
			: {},
	component: StorageRoute,
});

function StorageRoute() {
	const { connection } = Route.useSearch();
	return <StorageBrowserPage key={connection ?? "list"} connectionId={connection} />;
}
