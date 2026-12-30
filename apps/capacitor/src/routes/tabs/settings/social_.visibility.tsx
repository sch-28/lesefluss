import { createFileRoute } from "@tanstack/react-router";
import { Shield } from "lucide-react";
import { PageHeader } from "@/components/app-shell/page-header";
import { PageBody } from "@/components/page-body";
import { SignInPanel } from "@/components/sync/sign-in-panel";
import { useSyncContext } from "@/contexts/sync-context";
import { SocialVisibility } from "@/pages/settings/social-visibility";
import { SocialGate } from "@/pages/social/social-gate";
import { useOwnSocialProfile } from "@/services/social/profile";

export const Route = createFileRoute("/tabs/settings/social_/visibility")({
	component: VisibilityRoute,
});

function VisibilityBody() {
	const profile = useOwnSocialProfile();
	return profile.data ? <SocialVisibility profile={profile.data} /> : null;
}

function VisibilityRoute() {
	const { isLoggedIn, isSessionResolved } = useSyncContext();
	return (
		<div className="bg-background">
			<PageHeader width="text" title="Who sees what" icon={Shield} backTo="/tabs/settings/social" />
			<PageBody width="text">
				{isSessionResolved && !isLoggedIn ? (
					<SignInPanel benefit="Choose what friends see of your profile, your reading and your stats." />
				) : (
					<SocialGate returnTo="/tabs/settings/social/visibility">
						<VisibilityBody />
					</SocialGate>
				)}
			</PageBody>
		</div>
	);
}
