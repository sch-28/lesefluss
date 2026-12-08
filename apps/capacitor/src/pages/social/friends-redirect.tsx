import { Navigate } from "@tanstack/react-router";
import { Users } from "lucide-react";
import { PageHeader } from "@/components/app-shell/page-header";
import { PageBody } from "@/components/page-body";
import { useOwnSocialProfile } from "@/services/social/profile";
import { SocialGate, Spinner } from "./social-gate";

function ToOwnFriends() {
	const me = useOwnSocialProfile();
	if (!me.data) return <Spinner />;
	return (
		<Navigate
			to="/tabs/social/profile/$userId"
			params={{ userId: me.data.userId }}
			search={{ tab: "friends" }}
			replace
		/>
	);
}

/** The friend list lives on one's own profile now; old links and back stacks land there. */
export default function FriendsRedirect() {
	return (
		<div className="bg-background">
			<PageHeader width="text" title="Friends" icon={Users} backTo="/tabs/social" />
			<PageBody width="text">
				<SocialGate returnTo="/tabs/social/friends">
					<ToOwnFriends />
				</SocialGate>
			</PageBody>
		</div>
	);
}
