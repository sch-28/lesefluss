import type { SocialRelationships } from "@lesefluss/core";
import { SocialAvatar } from "@lesefluss/ui/social-avatar";
import { Link } from "@tanstack/react-router";
import { UserPlus } from "lucide-react";
import { AddByHandleField } from "@/components/social/add-by-handle-field";
import { ProgressBar, SECTION_ACTION, SocialSection } from "@/components/social/social-ui";
import { formatPercent } from "@/utils/format-percent";

/** Friends as faces, each with how far they are in the book they read now; the card's Friends count lists them. */
export function FriendsRow({ friends }: { friends: SocialRelationships["friends"] }) {
	return (
		<SocialSection
			title="Friends"
			action={
				<Link to="/tabs/social/invite-link" className={SECTION_ACTION}>
					<UserPlus className="size-4" />
					Invite a friend
				</Link>
			}
		>
			<ul className="m-0 -mx-4 flex list-none gap-3 overflow-x-auto px-4 pt-1 pb-2">
				{friends.map((f) => (
					<li key={f.userId} className="w-[72px] shrink-0">
						<Link
							to="/tabs/social/profile/$userId"
							params={{ userId: f.userId }}
							aria-label={
								f.nowReading
									? `${f.name}, reading ${f.nowReading.title}, ${formatPercent(f.nowReading.progressPercent)}`
									: f.name
							}
							className="block text-center text-foreground no-underline"
						>
							<SocialAvatar
								name={f.name}
								avatarUrl={f.avatarUrl}
								size="md"
								className="mx-auto size-[66px] text-lg"
							/>
							<div className="mt-1.5 truncate font-semibold text-xs">{f.name}</div>
							<div className="mt-px truncate text-2xs text-muted-foreground">
								{f.nowReading?.title ?? `@${f.handle}`}
							</div>
							{f.nowReading && (
								<ProgressBar
									percent={f.nowReading.progressPercent}
									className="mx-auto mt-1 h-1 w-12"
								/>
							)}
						</Link>
					</li>
				))}
			</ul>
			<p className="m-0 mt-2 text-muted-foreground text-xs">Know their handle?</p>
			<AddByHandleField className="mt-2" />
		</SocialSection>
	);
}
