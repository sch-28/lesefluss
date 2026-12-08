import { createFileRoute } from "@tanstack/react-router";
import FriendsRedirect from "@/pages/social/friends-redirect";

export const Route = createFileRoute("/tabs/social/friends")({
	component: FriendsRedirect,
});
