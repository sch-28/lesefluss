import { cn } from "@lesefluss/ui/utils";
import { Minus, Target } from "lucide-react";
import { useState } from "react";
import { useContinueReading } from "../../hooks/use-continue-reading";
import { canStartGoal } from "../../pages/library/reading-goal/goal-model";
import { GoalSheetFor } from "../../pages/library/reading-goal/goal-sheet-for";
import { queryHooks } from "../../services/db/hooks";
import { formatGoalProgress, summarizeTodayGoals } from "../../services/stats/today-goal-summary";
import { GoalRing } from "../goal-ring";

const RING_SIZE = 32;

function streakLabel(days: number): string {
	return days > 0 ? `${days}-day streak` : "No streak yet";
}

/**
 * Today's goals and the streak as a ring in the sidebar's footer row, named in its
 * tooltip; a click continues the book read last. The streak shows even with no book
 * to continue or to set a goal for.
 */
export function SidebarGoalCard({ isCollapsed }: { isCollapsed: boolean }) {
	const continueReading = useContinueReading();
	const plans = queryHooks.useActiveGoalPlans();
	const streak = queryHooks.useStatsStreak();
	const [isSetupOpen, setSetupOpen] = useState(false);

	if (!plans.data) return null;
	const book = continueReading?.book;
	const summary = summarizeTodayGoals(plans.data);
	const streakText = streakLabel(streak.data?.current ?? 0);

	if (summary.kind === "goals") {
		const goals = `${formatGoalProgress(summary)}, ${streakText}`;
		return (
			<RingButton
				isCollapsed={isCollapsed}
				label={book ? `Continue ${book.title}: ${goals}` : `Today's reading goals: ${goals}`}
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
			label={book ? `Continue ${book.title}: ${streakText}` : streakText}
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
