import { cn } from "@lesefluss/ui/utils";
import { Minus, Target } from "lucide-react";
import { useState } from "react";
import { useContinueReading } from "../../hooks/use-continue-reading";
import { useLocalDayNow } from "../../hooks/use-local-day";
import { useTodayTotals } from "../../hooks/use-today-totals";
import { canStartGoal } from "../../pages/library/reading-goal/goal-model";
import { GoalSheetFor } from "../../pages/library/reading-goal/goal-sheet-for";
import { queryHooks } from "../../services/db/hooks";
import { formatGoalProgress, summarizeTodayGoals } from "../../services/stats/today-goal-summary";
import { todayMinutes } from "../../services/stats/today-minutes";
import { formatMinutes } from "../../utils/date-utils";
import { GoalRing } from "../goal-ring";

const RING_SIZE = 32;

function streakLabel(days: number): string {
	return days > 0 ? `${days}-day streak` : "no streak yet";
}

/**
 * Today's goals and the streak as a ring in the sidebar's footer row, named in its
 * tooltip with today's minutes over every book, the session sheet's number; a click
 * continues the book read last. The streak shows even with no book to continue or
 * to set a goal for.
 */
export function SidebarGoalCard({ isCollapsed }: { isCollapsed: boolean }) {
	const continueReading = useContinueReading();
	const plans = queryHooks.useActiveGoalPlans();
	const streak = queryHooks.useStatsStreak();
	const today = useTodayTotals(useLocalDayNow());
	const [isSetupOpen, setSetupOpen] = useState(false);

	if (!plans.data) return null;
	const book = continueReading?.book;
	const summary = summarizeTodayGoals(plans.data);
	const streakText = streakLabel(streak.data?.current ?? 0);
	const todayText = today.data ? `today ${formatMinutes(todayMinutes(today.data.minutes))}, ` : "";
	const named = (status: string) =>
		book ? `Continue ${book.title}: ${todayText}${status}` : capitalize(`${todayText}${status}`);

	if (summary.kind === "goals") {
		return (
			<RingButton
				isCollapsed={isCollapsed}
				label={named(`goal ${formatGoalProgress(summary)}, ${streakText}`)}
				onClick={continueReading?.open}
				ring={<GoalRing size={RING_SIZE} fraction={summary.fraction} isMet={summary.isMet} />}
				testId="sidebar-goal-card"
			/>
		);
	}

	if (book && canStartGoal(book)) {
		return (
			<>
				<RingButton
					isCollapsed={isCollapsed}
					label={`Set a reading goal for ${book.title}`}
					onClick={() => setSetupOpen(true)}
					ring={
						<GoalRing size={RING_SIZE} fraction={0}>
							<Target className="size-3.5 text-muted-foreground" />
						</GoalRing>
					}
					testId="sidebar-goal-card-empty"
				/>
				<GoalSheetFor
					book={book}
					existing={null}
					isOpen={isSetupOpen}
					onClose={() => setSetupOpen(false)}
				/>
			</>
		);
	}

	return (
		<RingButton
			isCollapsed={isCollapsed}
			label={named(streakText)}
			onClick={continueReading?.open}
			ring={
				<GoalRing size={RING_SIZE} fraction={0}>
					<Minus className="size-3 text-muted-foreground" />
				</GoalRing>
			}
			testId="sidebar-goal-card-streak"
		/>
	);
}

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

function RingButton({
	isCollapsed,
	label,
	onClick,
	ring,
	testId,
}: {
	isCollapsed: boolean;
	label: string;
	/** Without one the ring is a plain status, not a button. */
	onClick?: () => void;
	ring: React.ReactNode;
	testId: string;
}) {
	const className = cn(
		"flex shrink-0 items-center justify-center text-sidebar-foreground",
		isCollapsed ? "w-16 py-2" : "size-10 rounded-md",
	);
	if (!onClick) {
		return (
			<div title={label} data-testid={testId} className={className}>
				{ring}
				<span className="sr-only">{label}</span>
			</div>
		);
	}
	return (
		<button
			type="button"
			title={label}
			aria-label={label}
			onClick={onClick}
			data-testid={testId}
			className={cn(
				className,
				"outline-none transition-colors duration-150 hover:bg-sidebar-foreground/10 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset",
			)}
		>
			{ring}
		</button>
	);
}
