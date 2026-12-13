import { createFileRoute } from "@tanstack/react-router";
import LibrarySearchPage from "@/pages/library/search/search-page";
import { parseLibrarySearch } from "@/pages/library/search/search-params";

export const Route = createFileRoute("/tabs/library/search")({
	validateSearch: parseLibrarySearch,
	component: LibrarySearchRoute,
});

function LibrarySearchRoute() {
	const { q = "", kind = null } = Route.useSearch();
	return <LibrarySearchPage q={q} kind={kind} />;
}
