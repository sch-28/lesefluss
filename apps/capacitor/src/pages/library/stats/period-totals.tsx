import { SegmentedControl } from "@lesefluss/ui/segmented-control";
import { cn } from "@lesefluss/ui/utils";
import { AnimatePresence, motion } from "framer-motion";
import { Loader2 } from "lucide-react";
import { CARD } from "@/components/card";
import { queryHooks } from "../../../services/db/hooks";
import { formatDuration } from "../../../utils/date-utils";
import { AnimatedNumber } from "./animated-number";
import { PERIODS, type Period, type PeriodWindow } from "./period";
import { StatsSection } from "./section-header";

const PERIOD_CHIP_LABELS: Record<Period, string> = {
	today: "Today",
	"7d": "7 days",
	"30d": "30 days",
	all: "All time",
};

interface Props {
	/** Page-level locked "now" so query keys stay stable across renders. */
	now: number;
	period: Period;
	range: PeriodWindow;
	onPeriodChange: (period: Period) => void;
	aside?: React.ReactNode;
}

export function PeriodTabs({
	period,
	onPeriodChange,
	className,
}: {
	period: Period;
	onPeriodChange: (period: Period) => void;
	className?: string;
}) {
	return (
		<SegmentedControl
			aria-label="Totals for"
			data-testid="period-control"
			className={cn("flex-wrap", className)}
			itemClassName="flex-[1_1_4rem]"
			value={period}
			onValueChange={onPeriodChange}
			options={PERIODS.map((p) => ({ value: p, label: PERIOD_CHIP_LABELS[p] }))}
		/>
	);
}

export function PeriodTotals({ now, period, range: win, onPeriodChange, aside }: Props) {
	const showPrev = period !== "all";

	const totals = queryHooks.useStatsPeriodTotals(win.start, now);
	const prev = queryHooks.useStatsClosedPeriodTotals(win.prevStart, win.prevEnd, showPrev);

	const isPending = totals.isPending;
	const data = totals.data ?? { minutes: 0, words: 0, booksFinished: 0 };
	const prevData = showPrev ? prev.data : undefined;

	function delta(current: number, previous: number | undefined): number | null {
		if (previous == null || previous === 0) return null;
		return Math.round(((current - previous) / previous) * 100);
	}

	const deltas = prevData
		? {
				minutes: delta(data.minutes, prevData.minutes),
				words: delta(data.words, prevData.words),
				booksFinished: delta(data.booksFinished, prevData.booksFinished),
			}
		: { minutes: null, words: null, booksFinished: null };
	const showFinished = isPending || data.booksFinished > 0;

	return (
		<StatsSection title="Totals" aside={aside} data-testid="stats-totals">
			<PeriodTabs period={period} onPeriodChange={onPeriodChange} className="mb-3" />

			<div className="@container">
				<AnimatePresence mode="wait">
					<motion.div
						key={period}
						initial={{ opacity: 0, y: 8 }}
						animate={{ opacity: 1, y: 0 }}
						exit={{ opacity: 0, y: -8 }}
						transition={{ duration: 0.25 }}
						className={cn(
							CARD,
							"grid @max-[16rem]:grid-cols-1 grid-cols-[repeat(auto-fit,minmax(4.5rem,1fr))] gap-3 @max-[calc(17rem+2px)]:whitespace-nowrap",
						)}
					>
						<Stat
							label="Time"
							value={data.minutes}
							format={(v) => formatDuration(v * 60_000)}
							delta={deltas.minutes}
							period={period}
							isPending={isPending}
						/>
						<Stat
							label="Words"
							value={data.words}
							delta={deltas.words}
							period={period}
							isPending={isPending}
						/>
						{/* Below 17rem the stats take several rows, and dropping a 0 would drop its row: the card would shrink as loading ends. */}
						<Stat
							label="Finished"
							value={data.booksFinished}
							delta={deltas.booksFinished}
							period={period}
							isPending={isPending}
							className={showFinished ? undefined : "@max-[calc(17rem+2px)]:block hidden"}
						/>
					</motion.div>
				</AnimatePresence>
			</div>
		</StatsSection>
	);
}

function Stat({
	label,
	value,
	format,
	delta,
	period,
	isPending,
	className,
}: {
	label: string;
	value: number;
	format?: (value: number) => string;
	delta: number | null;
	period: Period;
	isPending: boolean;
	className?: string;
}) {
	return (
		<div className={cn("text-center", className)}>
			<div className="flex min-h-7 items-center justify-center font-semibold text-2xl tabular-nums leading-7">
				{isPending ? (
					<Loader2 aria-label="Loading" className="size-5 animate-spin text-muted-foreground" />
				) : (
					<AnimatedNumber value={value} format={format} />
				)}
			</div>
			<div className="mt-1 text-muted-foreground text-sm">{label}</div>
			{/* The line stays while the previous period loads, so the grid keeps its height. */}
			{period !== "all" && (
				<div className="mt-1 h-lh font-medium text-2xs text-muted-foreground">
					{delta != null && `${delta >= 0 ? "▲" : "▼"} ${Math.abs(delta)}%`}
				</div>
			)}
		</div>
	);
}
