import {
	DEFAULT_PROFILE_STATS,
	DEFAULT_PROFILE_STATS_PERIOD,
	type OwnSocialProfile,
	PROFILE_STAT_KEYS,
	PROFILE_STAT_PERIODS,
	type ProfileStatKey,
	type ProfileStatPeriod,
	SESSION_PROFILE_STATS,
} from "@lesefluss/core";
import { FilterChip } from "@lesefluss/ui/filter-chip";
import { SegmentedControl } from "@lesefluss/ui/segmented-control";
import { cn } from "@lesefluss/ui/utils";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { CARD } from "@/components/card";
import { StatTile } from "@/components/stat-tile";
import { toast } from "@/components/toast";
import { queryHooks } from "@/services/db/hooks";
import { socialKeys } from "@/services/db/hooks/query-keys";
import { SAVE_FAILED_MESSAGE, useUpdateSocialProfile } from "@/services/social/profile";
import { deviceTimeZone, useProfileView } from "@/services/social/profile-view";
import { STAT_CHIP_LABELS } from "../library/stats/share-stats-button";
import { selectedStatTiles } from "../social/selected-stat-tiles";

const PERIOD_LABELS: Record<ProfileStatPeriod, string> = { year: "This year", all: "All time" };

// Two columns, or one once large text needs more than half the card for a figure.
const TILE_GRID =
	"grid grid-cols-[repeat(auto-fill,minmax(max(7rem,calc(50%_-_0.375rem)),1fr))] gap-3";

/** Which stats friends see, under the Reading stats toggle; saves on each change like the switches. */
export function SocialProfileStats({
	profile,
	disabled,
}: {
	profile: OwnSocialProfile;
	disabled: boolean;
}) {
	const update = useUpdateSocialProfile();
	const queryClient = useQueryClient();
	const { data: settings } = queryHooks.useSettings();
	const saved = profile.profileStats ?? [...DEFAULT_PROFILE_STATS];
	const savedPeriod = profile.profileStatsPeriod ?? DEFAULT_PROFILE_STATS_PERIOD;
	// Local, so two quick taps build on each other instead of on the last saved list.
	const [stats, setStats] = useState<ProfileStatKey[]>(saved);
	const [period, setPeriod] = useState<ProfileStatPeriod>(savedPeriod);
	const savedKey = saved.join(",");
	useEffect(() => {
		setStats(savedKey ? (savedKey.split(",") as ProfileStatKey[]) : []);
	}, [savedKey]);
	useEffect(() => setPeriod(savedPeriod), [savedPeriod]);

	const example = useProfileView(profile.userId, { asFriend: true });
	const save = (patch: {
		profileStats?: ProfileStatKey[];
		profileStatsPeriod?: ProfileStatPeriod;
	}) => {
		const zone = deviceTimeZone();
		update.mutate(
			{ ...patch, ...(zone && zone !== profile.timeZone ? { timeZone: zone } : {}) },
			{
				onSuccess: () =>
					void queryClient.invalidateQueries({
						queryKey: socialKeys.profileView(profile.userId, true),
					}),
				onError: () => {
					setStats(saved);
					setPeriod(savedPeriod);
					toast.error(SAVE_FAILED_MESSAGE);
				},
			},
		);
	};
	const toggle = (key: ProfileStatKey) => {
		const next = stats.includes(key)
			? stats.filter((k) => k !== key)
			: PROFILE_STAT_KEYS.filter((k) => k === key || stats.includes(k));
		setStats(next);
		save({ profileStats: next });
	};
	const choosePeriod = (next: ProfileStatPeriod) => {
		setPeriod(next);
		save({ profileStatsPeriod: next });
	};

	const isSyncStatsOff = settings?.syncStats === false;
	const zone = profile.timeZone ?? deviceTimeZone() ?? "UTC";
	const tiles = example.data?.sections.selectedStats
		? selectedStatTiles(example.data.sections.selectedStats)
		: [];

	return (
		<div
			className={cn("flex flex-col gap-3 px-4 pt-1 pb-4", disabled && "opacity-50")}
			data-testid="profile-stats-selection"
		>
			<fieldset aria-label="Stats friends see" className="m-0 flex flex-wrap gap-2 border-0 p-0">
				{PROFILE_STAT_KEYS.map((key) => (
					<FilterChip
						key={key}
						selected={stats.includes(key)}
						disabled={disabled}
						onClick={() => toggle(key)}
						data-testid={`profile-stat-${key}`}
					>
						{STAT_CHIP_LABELS[key]}
					</FilterChip>
				))}
			</fieldset>
			<SegmentedControl
				aria-label="Stats period"
				value={period}
				onValueChange={choosePeriod}
				options={PROFILE_STAT_PERIODS.map((p) => ({ value: p, label: PERIOD_LABELS[p] }))}
				className={cn(disabled && "pointer-events-none")}
			/>
			{stats.length === 0 && (
				<p className="m-0 text-muted-foreground text-xs">
					Nothing selected: friends don't see your reading stats or milestones.
				</p>
			)}
			{isSyncStatsOff && stats.some((k) => SESSION_PROFILE_STATS.includes(k)) && (
				<p className="m-0 text-muted-foreground text-xs" data-testid="profile-stats-sync-off">
					Reading stats sync is off, so reading time, speed and streak can't appear on your profile.
				</p>
			)}
			<p className="m-0 text-muted-foreground text-xs">
				Years and streaks are counted in your time zone, {zone}. Friends never see it.
			</p>
			{!disabled && stats.length > 0 && (
				<section aria-label="What friends see" data-testid="profile-stats-example">
					<p className="mt-0 mb-2 font-medium text-muted-foreground text-xs">What friends see</p>
					{example.isPending ? (
						// One tile per chosen stat while loading, so the list below does not shift.
						<div className={TILE_GRID} aria-busy="true">
							{stats.map((key) => (
								<StatTile
									key={key}
									value={<span className="invisible">0</span>}
									label={STAT_CHIP_LABELS[key]}
									className={cn(CARD, "p-3")}
								/>
							))}
						</div>
					) : tiles.length > 0 ? (
						<div className={TILE_GRID}>
							{tiles.map((tile) => (
								<StatTile
									key={tile.label}
									value={tile.value}
									label={tile.label}
									className={cn(CARD, "p-3")}
								/>
							))}
						</div>
					) : (
						<p className={cn(CARD, "m-0 p-3 text-muted-foreground text-sm")}>
							No synced reading for these stats yet.
						</p>
					)}
				</section>
			)}
		</div>
	);
}
