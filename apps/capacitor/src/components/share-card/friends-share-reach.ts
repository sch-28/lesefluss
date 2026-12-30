import type { OwnSocialProfile } from "@lesefluss/core";

type Visibility = Pick<OwnSocialProfile, "visibility" | "showHighlights" | "feedEnabled">;

/** What friends get of a shared highlight under the profile's visibility settings. Only a first share enters their feeds. */
export function friendsShareReach(
	profile: Visibility,
	isShared: boolean,
): {
	isVisible: boolean;
	text: string;
	sharedToast: string;
} {
	if (profile.visibility !== "friends")
		return {
			isVisible: false,
			text: "Your profile is private, so friends can't see this highlight.",
			sharedToast: "Shared, but hidden while your profile is private",
		};
	if (!profile.showHighlights)
		return {
			isVisible: false,
			text: "Shared highlights are switched off on your profile, so friends can't see this one.",
			sharedToast: "Shared, but hidden while shared highlights are off",
		};
	return {
		isVisible: true,
		text:
			profile.feedEnabled && !isShared
				? "Shown on your profile and in your friends' feeds. Only friends can see it."
				: "Shown on your profile. Only friends can see it.",
		sharedToast: "Shared with your friends",
	};
}
