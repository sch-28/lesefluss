import { isProfileVisibility, type OwnSocialProfile } from "@lesefluss/core";
import { RadioGroup, RadioGroupItem } from "@lesefluss/ui/radio-group";
import { useQueryClient } from "@tanstack/react-query";
import { Eye } from "lucide-react";
import { useState } from "react";
import { ToggleRow } from "@/components/app-shell/toggle-row";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { NavRow } from "@/components/settings/settings-row";
import { SettingsSection } from "@/components/settings/settings-section";
import { toast } from "@/components/toast";
import { socialKeys } from "@/services/db/hooks/query-keys";
import { SAVE_FAILED_MESSAGE, useUpdateSocialProfile } from "@/services/social/profile";
import { SocialProfileStats } from "./social-profile-stats";

/** Who sees what on the profile; each switch saves on its own, as settings do. */
export function SocialVisibility({ profile }: { profile: OwnSocialProfile }) {
	const update = useUpdateSocialProfile();
	const queryClient = useQueryClient();
	const [isConfirmingFeedOff, setIsConfirmingFeedOff] = useState(false);
	const onError = () => toast.error(SAVE_FAILED_MESSAGE);
	const save = (patch: Parameters<typeof update.mutate>[0]) => update.mutate(patch, { onError });
	const isPrivate = profile.visibility === "private";

	return (
		<>
			<SettingsSection title="Profile visibility">
				<RadioGroup
					value={profile.visibility}
					onValueChange={(v) => isProfileVisibility(v) && save({ visibility: v })}
					className="gap-0"
				>
					<label
						htmlFor="social-visibility-friends"
						className="flex cursor-pointer items-start gap-3 px-4 py-3"
					>
						<RadioGroupItem id="social-visibility-friends" value="friends" className="mt-0.5" />
						<span className="min-w-0">
							<span className="block font-medium text-foreground text-sm">Friends</span>
							<span className="block text-muted-foreground text-xs">
								Friends see your bio and the sections you leave on. There is no public option.
							</span>
						</span>
					</label>
					<label
						htmlFor="social-visibility-private"
						className="flex cursor-pointer items-start gap-3 border-border border-t px-4 py-3"
					>
						<RadioGroupItem id="social-visibility-private" value="private" className="mt-0.5" />
						<span className="min-w-0">
							<span className="block font-medium text-foreground text-sm">Private</span>
							<span className="block text-muted-foreground text-xs">
								Friends see only your name, handle and picture.
							</span>
						</span>
					</label>
				</RadioGroup>
			</SettingsSection>

			<SettingsSection
				title="Sections shown to friends"
				hint={isPrivate ? "Hidden while your profile is private." : undefined}
			>
				<ToggleRow
					title="Currently reading"
					subtitle="The books you have in progress"
					checked={profile.showCurrentlyReading}
					disabled={isPrivate}
					onCheckedChange={(v) => save({ showCurrentlyReading: v })}
				/>
				<ToggleRow
					title="Finished books"
					subtitle="Books you have completed"
					checked={profile.showFinished}
					disabled={isPrivate}
					onCheckedChange={(v) => save({ showFinished: v })}
				/>
				<ToggleRow
					title="Reading stats"
					subtitle="Time read, streaks and speed"
					checked={profile.showStats}
					disabled={isPrivate}
					onCheckedChange={(v) => save({ showStats: v })}
				/>
				{profile.showStats && <SocialProfileStats profile={profile} disabled={isPrivate} />}
				<ToggleRow
					title="Milestones"
					subtitle="Words, hours, books, streaks and RSVP speed reached"
					checked={profile.showMilestones}
					disabled={isPrivate || !profile.showStats}
					onCheckedChange={(v) => save({ showMilestones: v })}
				/>
				<ToggleRow
					title="Shared highlights"
					subtitle="Highlights you choose to share from your books"
					checked={profile.showHighlights}
					disabled={isPrivate}
					onCheckedChange={(v) => save({ showHighlights: v })}
				/>
			</SettingsSection>

			<SettingsSection title="Activity feed">
				<ToggleRow
					title="Share my reading activity in friends' feeds"
					subtitle="When you start or finish a book or share a highlight. Only while your profile and that section are visible to friends."
					checked={profile.feedEnabled}
					onCheckedChange={(v) => (v ? save({ feedEnabled: true }) : setIsConfirmingFeedOff(true))}
				/>
			</SettingsSection>

			<SettingsSection title="Buddy reads">
				<ToggleRow
					title="Share live reading activity"
					subtitle="Buddy-read members see when you are reading and how fast. Off also hides theirs from you."
					checked={profile.shareLiveReading}
					onCheckedChange={(v) => save({ shareLiveReading: v })}
				/>
			</SettingsSection>

			<SettingsSection>
				<NavRow
					icon={Eye}
					title="Preview as a friend"
					subtitle="See your profile exactly as a friend sees it."
					to="/tabs/social/profile/$userId"
					params={{ userId: profile.userId }}
					search={{ as: "friend" }}
				/>
			</SettingsSection>

			<ConfirmDialog
				open={isConfirmingFeedOff}
				onOpenChange={setIsConfirmingFeedOff}
				title="Stop sharing your reading activity?"
				description="Your existing activity is removed from your friends' feeds, and nothing new is shared until you switch this on again."
				confirmLabel="Stop sharing"
				destructive
				onConfirm={() =>
					update.mutate(
						{ feedEnabled: false },
						{
							onSuccess: () => void queryClient.invalidateQueries({ queryKey: socialKeys.feed }),
							onError,
						},
					)
				}
			/>
		</>
	);
}
