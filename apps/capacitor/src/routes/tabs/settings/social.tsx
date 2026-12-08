import { createFileRoute } from "@tanstack/react-router";
import { UserRound } from "lucide-react";
import { PageHeader } from "@/components/app-shell/page-header";
import { PageBody } from "@/components/page-body";
import { useSyncContext } from "@/contexts/sync-context";
import { SocialProfileEdit } from "@/pages/settings/social-profile-edit";
import { SocialGate } from "@/pages/social/social-gate";
import { useOwnSocialProfile } from "@/services/social/profile";

export const Route = createFileRoute("/tabs/settings/social")({
	component: EditProfileRoute,
});

function EditProfileRoute() {
	const { isLoggedIn } = useSyncContext();
	const profile = useOwnSocialProfile(isLoggedIn);
	if (isLoggedIn && profile.data?.handle) {
		return <SocialProfileEdit key={profile.data.userId} profile={profile.data} />;
	}
	// Signed out, loading, offline or without a handle: the gate says which and never renders its children.
	return (
		<div className="bg-background">
			<PageHeader width="text" title="Edit profile" icon={UserRound} />
			<PageBody width="text">
				<SocialGate
					returnTo="/tabs/settings/social"
					signedOut={{
						title: "Your social profile",
						message:
							"Pick a handle and a picture, add friends through your invite link, read books together and choose what friends see.",
					}}
				>
					{null}
				</SocialGate>
			</PageBody>
		</div>
	);
}
