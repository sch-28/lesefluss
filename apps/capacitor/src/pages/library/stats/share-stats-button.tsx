import { PROFILE_STAT_KEYS, type ProfileStatKey } from "@lesefluss/core";
import { Button } from "@lesefluss/ui/button";
import { FilterChip } from "@lesefluss/ui/filter-chip";
import { SegmentedControl } from "@lesefluss/ui/segmented-control";
import { Switch } from "@lesefluss/ui/switch";
import { Link } from "@tanstack/react-router";
import { ChevronRight, Share2 } from "lucide-react";
import { useMemo, useState } from "react";
import { ShareCardSheet } from "../../../components/share-card/share-card-sheet";
import { queryHooks } from "../../../services/db/hooks";
import { hasPeriodActivity, statsCardData } from "../../../services/share-card/card-data";
import {
	readStatsCardPrefs,
	type StatsCardPrefs,
	writeStatsCardPrefs,
} from "../../../services/share-card/stats-card-prefs";
import {
	CARD_PERIOD_LABELS,
	CARD_PERIODS,
	cardPeriodTitle,
	cardPeriodWindow,
} from "../../../services/stats/card-period";

export const STAT_CHIP_LABELS: Record<ProfileStatKey, string> = {
	booksFinished: "Books finished",
	wordsRead: "Words read",
	readingTime: "Reading time",
	readingSpeed: "Reading speed",
	currentStreak: "Current streak",
};

/** The Overview's Share action: a stats card for this month, this year or all time, from local data only. */
export function ShareStatsButton({ now }: { now: number }) {
	const [isOpen, setIsOpen] = useState(false);
	return (
		<>
			<Button
				variant="outline"
				size="sm"
				onClick={() => setIsOpen(true)}
				aria-label="Share stats card"
				data-testid="share-stats-card"
			>
				<Share2 />
				Share
			</Button>
			{isOpen && <ShareStatsSheet now={now} onClose={() => setIsOpen(false)} />}
		</>
	);
}

export function ShareStatsSheet({ now, onClose }: { now: number; onClose: () => void }) {
	const [prefs, setPrefs] = useState<StatsCardPrefs>(readStatsCardPrefs);
	const update = (next: Partial<StatsCardPrefs>) => {
		const merged = { ...prefs, ...next };
		setPrefs(merged);
		writeStatsCardPrefs(merged);
	};

	const range = useMemo(() => cardPeriodWindow(prefs.period, now), [prefs.period, now]);
	const totals = queryHooks.useStatsPeriodTotals(range.start, range.end);
	const speed = queryHooks.useStatsSpeedModel();
	const streak = queryHooks.useStatsStreak();
	const titles = queryHooks.useStatsFinishedTitles(range.start, range.end, prefs.showTitles);

	const isLoading =
		totals.isPending ||
		speed.isPending ||
		streak.isPending ||
		(prefs.showTitles && titles.isPending);
	const model = speed.data;
	const readingWpm = model && model.reading.source !== "default" ? model.reading.wpm : null;

	const card = useMemo(() => {
		if (isLoading || !totals.data) return null;
		return statsCardData({
			stats: prefs.stats,
			totals: totals.data,
			readingWpm,
			currentStreakDays: streak.data?.current ?? 0,
			titles: prefs.showTitles ? (titles.data ?? []) : [],
			kicker: `Reading · ${cardPeriodTitle(prefs.period, now)}`,
		});
	}, [isLoading, totals.data, prefs, readingWpm, streak.data, titles.data, now]);

	const empty = isLoading
		? null
		: !totals.data || !hasPeriodActivity(totals.data)
			? `No reading ${prefs.period === "all" ? "yet" : `${CARD_PERIOD_LABELS[prefs.period].toLowerCase()}`}, so there is nothing to put on a card.`
			: !card
				? "None of the chosen stats has a value for this period. Choose another stat."
				: null;

	const toggleStat = (key: ProfileStatKey) => {
		const stats = prefs.stats.includes(key)
			? prefs.stats.filter((k) => k !== key)
			: PROFILE_STAT_KEYS.filter((k) => k === key || prefs.stats.includes(k));
		update({ stats });
	};

	return (
		<ShareCardSheet
			card={card}
			onClose={onClose}
			filename={`lesefluss-stats-${prefs.period}`}
			title="Share stats"
			description="An image of your reading stats to share."
			withHandle={false}
			empty={empty}
			header={
				<SegmentedControl
					aria-label="Period"
					data-testid="stats-card-period"
					value={prefs.period}
					onValueChange={(period) => update({ period })}
					options={CARD_PERIODS.map((p) => ({ value: p, label: CARD_PERIOD_LABELS[p] }))}
				/>
			}
		>
			<fieldset aria-label="Stats on the card" className="m-0 flex flex-wrap gap-2 border-0 p-0">
				{PROFILE_STAT_KEYS.map((key) => (
					<FilterChip
						key={key}
						selected={prefs.stats.includes(key)}
						onClick={() => toggleStat(key)}
						data-testid={`stats-card-stat-${key}`}
					>
						{STAT_CHIP_LABELS[key]}
					</FilterChip>
				))}
			</fieldset>
			<div className="flex items-center justify-between gap-3 text-sm">
				<span id="stats-card-titles">
					Show book titles
					<span className="block text-muted-foreground text-xs">
						Up to three books finished in this period
					</span>
				</span>
				<Switch
					aria-labelledby="stats-card-titles"
					checked={prefs.showTitles}
					onCheckedChange={(showTitles) => update({ showTitles })}
					data-testid="stats-card-show-titles"
				/>
			</div>
			<Link
				to="/tabs/settings/social/visibility"
				className="flex min-h-12 items-center justify-between gap-3 text-muted-foreground text-sm"
			>
				Choose what friends see on your profile
				<ChevronRight className="size-4 shrink-0" aria-hidden="true" />
			</Link>
		</ShareCardSheet>
	);
}
