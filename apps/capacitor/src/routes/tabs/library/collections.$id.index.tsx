import { createFileRoute } from "@tanstack/react-router";
import CollectionDetail from "@/pages/library/collection-detail";

export const Route = createFileRoute("/tabs/library/collections/$id/")({
	component: CollectionDetailRoute,
});

function CollectionDetailRoute() {
	const { id } = Route.useParams();
	return <CollectionDetail key={id} id={id} />;
}
