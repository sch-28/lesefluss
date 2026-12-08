import { createFileRoute } from "@tanstack/react-router";
import ProfilePage, { parseProfileSearch } from "@/pages/social/profile";

export const Route = createFileRoute("/tabs/social/profile/$userId")({
	validateSearch: parseProfileSearch,
	component: ProfileRoute,
});

function ProfileRoute() {
	const { userId } = Route.useParams();
	const { as, tab } = Route.useSearch();
	const navigate = Route.useNavigate();
	return (
		<ProfilePage
			userId={userId}
			isPreview={as === "friend"}
			tab={tab ?? "books"}
			onTabChange={(next) =>
				navigate({
					search: (prev) => ({ ...prev, tab: next === "books" ? undefined : next }),
					replace: true,
				})
			}
		/>
	);
}
