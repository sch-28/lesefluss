import { cn } from "@lesefluss/ui/utils";
import {
	BookOpen,
	Check,
	ChevronRight,
	Clock,
	Files,
	Gauge,
	Hourglass,
	Target,
	Type,
	Zap,
} from "lucide-react";
import type { ReactNode } from "react";
import { CARD_TILE } from "@/components/card";
import { STAT_CAPTION } from "@/components/stat-tile";
import { formatCount } from "@/utils/format-number";
import { goalTone } from "../../pages/library/reading-goal/goal-model";
import { pageLabel } from "../../services/page-books";
import type { ReadingGoalPlan } from "../../services/stats/reading-goal";
import type { SummaryStats } from "../../services/stats/session-summary";
import {
	formatDayKey,
	formatDuration,
	formatMinutes,
	formatMinutesOf,
} from "../../utils/date-utils";
import { formatPercent } from "../../utils/format-percent";
import { estimatePages } from "../../utils/reading-time";
import { GoalRing } from "../goal-ring";
import { Sparkline } from "../sparkline";

function Tile({
	icon,
	label,
	children,
	className,
	testId,
	onClick,
}: {
	icon: ReactNode;
	label: string;
	children: ReactNode;
	className?: string;
	testId?: string;
	onClick?: () => void;
}) {
	const body = (
		<>
			<span className={cn("flex items-center gap-2", STAT_CAPTION)}>
				{icon}
				{label}
				{onClick && <ChevronRight className="ml-auto size-3.5" aria-hidden />}
			</span>
			{children}
		</>
	);
	const tileClass = cn(CARD_TILE, "flex flex-col gap-1 rounded-xl", className);
	return onClick ? (
		<button
			type="button"
			onClick={onClick}
			className={cn(tileClass, "text-left hover:bg-muted")}
			data-testid={testId}
		>
			{body}
		</button>
	) : (
		<div className={tileClass} data-testid={testId}>
			{body}
		</div>
	);
}

const Value = ({ children }: { children: ReactNode }) => (
	<span className="font-semibold text-xl tabular-nums leading-tight">{children}</span>
);

const Caption = ({ children }: { children: ReactNode }) => (
	<span className="text-2xs text-muted-foreground tabular-nums">{children}</span>
);

export function TimeTile({ activeMs, todayMinutes }: { activeMs: number; todayMinutes: number }) {
	return (
		<Tile icon={<Clock className="size-3" />} label="Time" testId="summary-time">
			<Value>{formatMinutes(Math.max(1, Math.floor(activeMs / 60_000)))}</Value>
			<Caption>Today {formatMinutes(todayMinutes)}</Caption>
		</Tile>
	);
}

/** "Goal 15 / 11 min" for a minute goal, so today's minutes over every book stay the Time tile's; "3.3% / 3.3% today · on track 12 Dec" for a percent goal. */
export function summaryGoalLine(plan: ReadingGoalPlan): string {
	if (plan.dailyMinutes !== null) {
		return `Goal ${formatMinutesOf(Math.floor(plan.progressToday.minutes), plan.dailyMinutes, " / ")}`;
	}
	const pace = goalTone(plan) === "behind" ? "behind, finish" : "on track";
	return `${formatPercent(plan.progressToday.percent, 1)} / ${formatPercent(plan.dailyTarget.percent, 1)} today · ${pace} ${formatDayKey(plan.projectedFinishDate)}`;
}

export function GoalRow({ plan }: { plan: ReadingGoalPlan }) {
	return (
		<div
			className="col-span-2 flex items-center gap-2 rounded-xl border border-border bg-muted/40 px-3 py-2 text-sm tabular-nums"
			data-testid="summary-goal"
			data-met={plan.isTodayMet}
		>
			<Target className="size-4 shrink-0 text-muted-foreground" aria-hidden />
			<span className="min-w-0 flex-1 truncate">{summaryGoalLine(plan)}</span>
			{plan.isTodayMet && (
				<span className="flex shrink-0 items-center gap-1 font-medium text-[var(--goal-met)] text-xs">
					<Check className="size-3.5" aria-hidden />
					Met
				</span>
			)}
		</div>
	);
}

export function WordsTile({ words }: { words: number }) {
	const pages = estimatePages(words);
	return (
		<Tile icon={<Type className="size-3" />} label="Words" testId="summary-words">
			<Value>{formatCount(words)}</Value>
			<Caption>
				{pages} {pages === 1 ? "page" : "pages"}
			</Caption>
		</Tile>
	);
}

/** A page book's tile in place of Words and Speed: it has no words to count. */
export function PagesTile({ pages }: { pages: NonNullable<SummaryStats["pages"]> }) {
	return (
		<Tile icon={<Files className="size-3" />} label="Pages" testId="summary-pages">
			<Value>{formatCount(pages.turned)}</Value>
			<Caption>{pageLabel(pages.pageIndex, pages.of)}</Caption>
		</Tile>
	);
}

export function SpeedTile({
	stats,
	trend,
	onOpen,
}: {
	stats: SummaryStats;
	trend: number[];
	onOpen: () => void;
}) {
	const delta = stats.deltaWpm;
	return (
		<Tile
			onClick={onOpen}
			icon={stats.isRsvp ? <Zap className="size-3" /> : <Gauge className="size-3" />}
			label={stats.isRsvp ? "RSVP speed" : "Speed"}
			testId="summary-speed"
		>
			{/* At 360 px the chip takes its own line rather than run over the tile's edge. */}
			<span
				className="flex flex-wrap items-baseline gap-x-2 gap-y-1"
				data-testid="summary-speed-line"
			>
				<Value>{stats.wpm ?? "–"}</Value>
				<span className="text-2xs text-muted-foreground">wpm</span>
				{delta !== null && (
					<span
						className={cn(
							"ml-auto whitespace-nowrap rounded-full px-1.5 text-2xs tabular-nums",
							delta >= 0 ? "bg-success/15 text-success" : "bg-muted text-muted-foreground",
						)}
						data-testid="summary-speed-delta"
					>
						{delta > 0 ? "↑" : delta < 0 ? "↓" : "±"}
						{Math.abs(delta)} {stats.isRsvp ? "vs RSVP avg" : "vs avg"}
					</span>
				)}
			</span>
			<Sparkline points={trend} />
		</Tile>
	);
}

export function BookTile({ from, to }: { from: number; to: number }) {
	const gained = Math.max(0, Math.round(to) - Math.round(from));
	return (
		<Tile icon={<BookOpen className="size-3" />} label="Book" testId="summary-book">
			<span className="flex items-center gap-2">
				<GoalRing size={30} fraction={to / 100} />
				<Value>{gained > 0 ? `+${formatPercent(gained)}` : formatPercent(to)}</Value>
			</span>
			<Caption>{gained > 0 ? `${Math.round(from)} → ${formatPercent(to)}` : "read"}</Caption>
		</Tile>
	);
}

export function TimeSavedTile({ rsvp }: { rsvp: NonNullable<SummaryStats["rsvp"]> }) {
	const bars = [
		{ label: "RSVP", ms: rsvp.rsvpMs, className: "bg-primary" },
		{ label: `Reading (${rsvp.baselineWpm} wpm)`, ms: rsvp.baselineMs, className: "bg-primary/40" },
	];
	return (
		<Tile
			icon={<Hourglass className="size-3" />}
			label="Time saved"
			className="col-span-2"
			testId="summary-time-saved"
		>
			<Value>{formatDuration(rsvp.savedMs)}</Value>
			<div className="flex flex-col gap-1">
				{bars.map((bar) => (
					<div key={bar.label} className="flex items-center gap-2 text-2xs text-muted-foreground">
						<span className="w-28 truncate">{bar.label}</span>
						<span className="h-1.5 flex-1 rounded-full bg-current/10">
							<span
								className={cn("block h-full rounded-full", bar.className)}
								style={{ width: `${(bar.ms / rsvp.baselineMs) * 100}%` }}
							/>
						</span>
						<span className="w-10 text-right tabular-nums">{formatDuration(bar.ms)}</span>
					</div>
				))}
			</div>
		</Tile>
	);
}
