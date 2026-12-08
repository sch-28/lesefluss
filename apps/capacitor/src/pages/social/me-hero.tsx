import type { OwnSocialProfile } from "@lesefluss/core";
import { SocialAvatar } from "@lesefluss/ui/social-avatar";
import { cn } from "@lesefluss/ui/utils";
import { Link, type LinkProps } from "@tanstack/react-router";
import { ChevronRight, Flame } from "lucide-react";
import type React from "react";
import { CARD_TILE } from "@/components/card";
import { CoverBackdrop } from "@/components/social/cover-backdrop";
import { useCurrentBook } from "@/components/social/social-ui";
import { queryHooks } from "@/services/db/hooks";
import { useBuddyReads } from "@/services/social/buddy-reads";

function StatLink({
	value,
	label,
	icon,
	testId,
	...link
}: {
	value: number;
	label: string;
	icon?: React.ReactNode;
	testId: string;
} & Pick<LinkProps, "to" | "params" | "search">) {
	return (
		<Link
			{...link}
			data-testid={testId}
			className={cn(
				CARD_TILE,
				"flex min-h-11 min-w-0 flex-col px-3 py-2 text-card-foreground no-underline transition-colors hover:bg-muted/60",
			)}
		>
			{/* The chevron sits beside the number so the label below gets the tile's full width. */}
			<span className="flex items-center gap-1 font-semibold text-lg tabular-nums leading-tight">
				{value}
				{icon}
				<ChevronRight className="ml-auto size-4 shrink-0 text-muted-foreground" />
			</span>
			<span className="block truncate text-2xs text-muted-foreground">{label}</span>
		</Link>
	);
}

/** The reader's own card: who they are, and each count leading to its own list. */
export function MeHero({ me, friendCount }: { me: OwnSocialProfile; friendCount: number }) {
	const book = useCurrentBook();
	const streak = queryHooks.useStatsStreak();
	const reads = useBuddyReads();
	const activeReads = (reads.data ?? []).filter((r) => r.status === "in_progress").length;

	return (
		<div
			// ui-rules-allow: card-surface -- a hero, not a card
			className="relative mt-4 overflow-hidden rounded-3xl border border-border bg-card text-card-foreground"
			data-testid="me-hero"
		>
			<CoverBackdrop src={book?.coverSrc ?? null} />
			<div className="relative flex flex-col gap-3 p-3">
				<Link
					to="/tabs/social/profile/$userId"
					params={{ userId: me.userId }}
					className="flex items-center gap-3 rounded-2xl p-1 text-card-foreground no-underline"
				>
					<SocialAvatar
						name={me.name}
						avatarUrl={me.avatarUrl}
						className="size-14 shrink-0 text-lg"
					/>
					<div className="min-w-0 flex-1">
						<div className="truncate font-semibold text-xl tracking-tight">{me.name}</div>
						<div className="truncate text-muted-foreground text-sm">
							@{me.handle} · Your profile
						</div>
					</div>
					<ChevronRight className="size-4 shrink-0 text-muted-foreground" />
				</Link>
				<div className="grid grid-cols-3 gap-2">
					<StatLink
						testId="me-hero-friends"
						value={friendCount}
						label={friendCount === 1 ? "Friend" : "Friends"}
						to="/tabs/social/profile/$userId"
						params={{ userId: me.userId }}
						search={{ tab: "friends" }}
					/>
					<StatLink
						testId="me-hero-buddy-reads"
						value={activeReads}
						label="Buddy reads"
						to="/tabs/social/buddy-reads"
					/>
					<StatLink
						testId="me-hero-streak"
						value={streak.data?.current ?? 0}
						label="Day streak"
						icon={<Flame className="size-4 text-primary" />}
						to="/tabs/stats"
					/>
				</div>
			</div>
		</div>
	);
}
