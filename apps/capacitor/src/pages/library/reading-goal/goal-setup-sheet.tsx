import { inclusiveDays } from "@lesefluss/core";
import { Button } from "@lesefluss/ui/button";
import { drawerSnapPoints } from "@lesefluss/ui/drawer";
import { FilterChip } from "@lesefluss/ui/filter-chip";
import { Slider } from "@lesefluss/ui/slider";
import { cn } from "@lesefluss/ui/utils";
import { ArrowLeftRight, CalendarDays, Lock, LockOpen } from "lucide-react";
import { useState } from "react";
import { CARD_TILE } from "@/components/card";
import { STAT_CAPTION } from "@/components/stat-tile";
import { SheetOrDialog } from "../../../components/sheet-or-dialog";
import { toast } from "../../../components/toast";
import { useDesktopOverlay } from "../../../hooks/use-media-query";
import { queryHooks } from "../../../services/db/hooks";
import type { Book, ReadingGoal } from "../../../services/db/schema";
import { areRemindersSupported } from "../../../services/goal-reminders";
import type { ReadingGoalPlan } from "../../../services/stats/reading-goal";
import { formatDayKey, localDateKey } from "../../../utils/date-utils";
import { formatPercent } from "../../../utils/format-percent";
import { log } from "../../../utils/log";
import { formatReadingTime } from "../../../utils/reading-time";
import { UNDO_WINDOW_MS } from "../stats/use-undoable-delete";
import { rsvpEstimateSpeed } from "../what-if-speed";
import {
	daysToSlider,
	GOAL_PRESETS,
	type GoalSetup,
	type GoalUnit,
	goalSpec,
	isMinuteSetup,
	lockToMode,
	MINUTE_PRESETS,
	MISSED_DAY_SENTENCE,
	minutesForDays,
	newGoalSetup,
	presetDays,
	rsvpComparison,
	seedFromGoal,
	setupValues,
	sliderToDays,
	switchGoalUnit,
	todayStartWord,
	type UnitSwitch,
} from "./goal-model";
import { GoalReminderRow } from "./goal-reminder-row";

const SNAP_POINTS = drawerSnapPoints([1]);

type Props = {
	isOpen: boolean;
	onClose: () => void;
	book: Book;
	wpm: number;
	/** The goal being edited, or null when setting a new one. */
	existing: { goal: ReadingGoal; plan: ReadingGoalPlan } | null;
};

export function GoalSetupSheet({ isOpen, onClose, book, wpm, existing }: Props) {
	const today = existing?.plan.today ?? localDateKey(Date.now());
	const seed = existing ? seedFromGoal(existing.goal, existing.plan) : newGoalSetup(today);
	const [setup, setSetup] = useState<GoalSetup>(seed);
	const [isCustomOpen, setCustomOpen] = useState(false);
	const [unitSwitch, setUnitSwitch] = useState<UnitSwitch | null>(null);
	const seedReminder = existing?.goal.reminderTime ?? null;
	const [reminderTime, setReminderTime] = useState<string | null>(seedReminder);
	const [wasOpen, setWasOpen] = useState(isOpen);
	const isDesktop = useDesktopOverlay();
	// Reseeded during render when the sheet opens, the same way the annotations sheet resets.
	if (isOpen !== wasOpen) {
		setWasOpen(isOpen);
		if (isOpen) {
			setSetup(seed);
			setUnitSwitch(null);
			setCustomOpen(false);
			setReminderTime(seedReminder);
		}
	}

	const { data: speedModel } = queryHooks.useStatsSpeedModel();
	const { data: settings } = queryHooks.useSettings();
	const { data: sessions } = queryHooks.useBookReadingSessions(existing ? "" : book.id);
	const create = queryHooks.useCreateReadingGoal();
	const replan = queryHooks.useReplanReadingGoal();
	const setReminder = queryHooks.useSetGoalReminder();
	const remove = queryHooks.useDeleteReadingGoal();
	const restore = queryHooks.useRestoreReadingGoal();
	const isBusy = create.isPending || replan.isPending || setReminder.isPending || remove.isPending;

	function removeGoal(goal: ReadingGoal) {
		remove.mutate(
			{ id: goal.id },
			{
				onSuccess: () => {
					onClose();
					toast.success("Goal removed", {
						action: { label: "Undo", onClick: () => restore.mutate({ goal }) },
						duration: UNDO_WINDOW_MS,
					});
				},
			},
		);
	}

	const setupBook = {
		today,
		wordCount: book.wordCount,
		// A replan restarts from the start of today, so an edit measures from there too.
		wordPosition: existing
			? existing.plan.dayStartWord
			: setup.lock === "date"
				? todayStartWord(sessions ?? [], book.wordPosition, Date.now())
				: book.wordPosition,
		wpm,
	};
	const values = setupValues(setup, setupBook);
	const isMinutes = isMinuteSetup(setup);
	// The same RSVP speed as the book page's RSVP hint, so one book shows one RSVP wpm.
	const rsvpSpeed = rsvpEstimateSpeed(speedModel?.rsvp?.wpm ?? null, settings?.wpm ?? null);
	const rsvp = rsvpSpeed ? rsvpComparison(values, setupBook, rsvpSpeed.wpm) : null;
	const presetMatch = GOAL_PRESETS.find((p) => presetDays(today, p.months) === values.days);
	const isCustom = isCustomOpen || !presetMatch;
	const dateLocked = setup.lock === "date";
	const isUnchanged =
		existing !== null &&
		setup.lock === seed.lock &&
		setup.days === seed.days &&
		setup.dailyPercent === seed.dailyPercent &&
		(setup.dailyMinutes ?? null) === (seed.dailyMinutes ?? null);

	const setDays = (days: number) =>
		setSetup((s) =>
			isMinuteSetup(s)
				? { lock: s.lock, days, dailyMinutes: minutesForDays(days, setupBook) }
				: { lock: s.lock, days },
		);
	const setUnit = (unit: GoalUnit) => {
		if (!dateLocked && (unit === "minutes") === isMinutes) return;
		const switched = switchGoalUnit(setup, unit, values, unitSwitch);
		setSetup(switched.setup);
		setUnitSwitch(switched.last);
	};

	const save = async () => {
		const spec = goalSpec(setup.lock, values);
		if (!existing) {
			await create.mutateAsync({ book, spec, reminderTime });
		} else {
			if (!isUnchanged) await replan.mutateAsync({ id: existing.goal.id, change: spec });
			if (reminderTime !== seedReminder) {
				await setReminder.mutateAsync({ id: existing.goal.id, reminderTime });
			}
		}
		onClose();
	};

	const readLabel = `${formatPercent((book.wordPosition / Math.max(1, book.wordCount)) * 100)} read`;
	return (
		<SheetOrDialog
			open={isOpen}
			dismissible={!isBusy}
			onOpenChange={(open) => {
				if (!open) onClose();
			}}
			snapPoints={SNAP_POINTS}
			drawerClassName="sm:mx-auto sm:max-w-lg @container @max-[18rem]:[&_[data-slot=drawer-header]]:flex-wrap"
			title={isDesktop ? `Reading goal for ${book.title}` : "Reading goal"}
			aside={isDesktop ? readLabel : `${book.title} · ${readLabel}`}
		>
			<div className="flex flex-col gap-4 overflow-y-auto px-4 pb-4">
				<div className="@container">
					<div className="grid @max-[14rem]:grid-cols-1 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2">
						<ValueCard
							isLocked={!dateLocked}
							onLock={() => setSetup((s) => ({ ...s, lock: "daily" }))}
							value={
								isMinutes ? `${values.dailyMinutes} min` : formatPercent(values.dailyPercent, 1)
							}
							label={
								isMinutes
									? `a day · ${formatPercent(values.dailyPercent, 1)}`
									: `a day · ${formatReadingTime(values.minutes)}`
							}
							lockLabel="Keep daily amount"
						/>
						<ArrowLeftRight
							className="size-4 @max-[14rem]:rotate-90 justify-self-center text-muted-foreground"
							aria-hidden
						/>
						<ValueCard
							isLocked={dateLocked}
							onLock={() => setSetup({ lock: "date", days: values.days })}
							value={formatDayKey(values.finishDate)}
							label={`finish · ${values.days}d`}
							lockLabel="Keep finish date"
						/>
					</div>
				</div>

				<div className="flex flex-wrap items-center gap-2" data-testid="goal-unit">
					<FilterChip selected={!isMinutes} onClick={() => setUnit("percent")}>
						% a day
					</FilterChip>
					<FilterChip selected={isMinutes} onClick={() => setUnit("minutes")}>
						Min a day
					</FilterChip>
					{isMinutes &&
						MINUTE_PRESETS.map((minutes) => {
							const isOn = values.dailyMinutes === minutes;
							return (
								<FilterChip
									key={minutes}
									selected={isOn}
									onClick={() =>
										setSetup({ lock: "daily", days: values.days, dailyMinutes: minutes })
									}
								>
									{minutes} min
								</FilterChip>
							);
						})}
				</div>

				<div className="flex flex-col gap-3">
					<span id="goal-duration-label" className="font-semibold text-muted-foreground text-xs">
						Duration
					</span>
					<Slider
						min={0}
						max={100}
						step={1}
						value={[daysToSlider(values.days)]}
						onValueChange={(v) => {
							setDays(sliderToDays(v[0] ?? 0));
							setCustomOpen(false);
						}}
						className="py-3"
						thumbProps={{
							"aria-labelledby": "goal-duration-label",
							"aria-valuetext": `${values.days} days, finish ${formatDayKey(values.finishDate)}`,
						}}
					/>
					<div className="flex justify-between text-2xs text-muted-foreground">
						<span>1 week</span>
						<span>1 month</span>
						<span>3 months</span>
						<span>1 year</span>
					</div>
				</div>

				<div className="flex flex-wrap gap-2">
					{GOAL_PRESETS.map((p) => {
						const isOn = !isCustom && presetMatch === p;
						return (
							<FilterChip
								key={p.label}
								selected={isOn}
								onClick={() => {
									setDays(presetDays(today, p.months));
									setCustomOpen(false);
								}}
							>
								{p.label}
							</FilterChip>
						);
					})}
					<FilterChip
						selected={isCustom}
						aria-expanded={isCustomOpen}
						onClick={() => setCustomOpen((open) => !open)}
					>
						<CalendarDays className="size-3.5" aria-hidden />
						{isCustom ? formatDayKey(values.finishDate) : "Custom date"}
					</FilterChip>
				</div>

				{isCustomOpen && (
					<label className="flex flex-col gap-1 text-muted-foreground text-xs">
						Finish on
						<input
							type="date"
							min={today}
							value={values.finishDate}
							onChange={(e) => {
								if (!e.target.value) return;
								const next = inclusiveDays(today, e.target.value);
								if (next >= 1) setDays(next);
							}}
							className="min-h-11 rounded-md border border-input bg-background px-3 text-base text-foreground"
						/>
					</label>
				)}

				{rsvp && (
					<div
						className="flex gap-3 rounded-lg border border-border bg-muted/40 px-3 py-3 text-sm"
						data-testid="goal-rsvp"
					>
						<span className="text-muted-foreground">RSVP at {rsvp.wpm} wpm</span>
						<span className="font-semibold tabular-nums">{rsvp.value}</span>
					</div>
				)}

				<p className="m-0 text-muted-foreground text-sm" data-testid="goal-missed-day">
					{MISSED_DAY_SENTENCE[lockToMode(setup.lock)]}
				</p>

				{areRemindersSupported() && (
					<GoalReminderRow value={reminderTime} onChange={setReminderTime} />
				)}

				<Button
					className="md:pointer-fine:self-end"
					onClick={() => save().catch((err) => log.warn("goals", "saving the goal failed:", err))}
					disabled={isBusy || book.wordCount <= 0}
				>
					{existing ? "Save goal" : "Start goal"}
				</Button>
				{existing && (
					<Button
						variant="ghost"
						className="text-destructive md:pointer-fine:self-end"
						disabled={isBusy}
						onClick={() => removeGoal(existing.goal)}
					>
						Remove goal
					</Button>
				)}
			</div>
		</SheetOrDialog>
	);
}

function ValueCard({
	isLocked,
	onLock,
	value,
	label,
	lockLabel,
}: {
	isLocked: boolean;
	onLock: () => void;
	value: string;
	label: string;
	lockLabel: string;
}) {
	const LockIcon = isLocked ? Lock : LockOpen;
	return (
		<button
			type="button"
			onClick={onLock}
			aria-label={`${value}, ${label}. ${lockLabel}`}
			className={cn(CARD_TILE, "px-2 py-2 text-left", isLocked && "border-2 border-foreground")}
		>
			<span className="flex items-center justify-between gap-2">
				<span className="font-semibold text-2xl tabular-nums leading-none">{value}</span>
				<LockIcon
					className={cn(
						"size-3.5 shrink-0",
						isLocked ? "text-foreground" : "text-muted-foreground",
					)}
					aria-hidden
				/>
			</span>
			<span className={cn("mt-1 block", STAT_CAPTION)}>{label}</span>
		</button>
	);
}
