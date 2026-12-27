import {
	type OwnSocialProfile,
	PROFILE_STAT_KEYS,
	PROFILE_STAT_PERIODS,
	type ProfileSelectedStats,
	type ProfileStatKey,
	type ProfileStatPeriod,
	type UpdateSocialProfileBody,
} from "@lesefluss/core";
import { RadioGroup, RadioGroupItem } from "@lesefluss/ui/radio-group";
import { useQuery } from "@tanstack/react-query";
import { socialClient } from "~/lib/social-client";

const STAT_LABELS: Record<ProfileStatKey, string> = {
	booksFinished: "Books finished",
	wordsRead: "Words read",
	readingTime: "Reading time",
	readingSpeed: "Reading speed",
	currentStreak: "Current streak",
};

const PERIOD_LABELS: Record<ProfileStatPeriod, string> = {
	year: "This year",
	all: "All time",
};

function browserTimeZone(): string | undefined {
	try {
		return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
	} catch {
		return undefined;
	}
}

function formatDuration(ms: number): string {
	const min = Math.max(0, Math.floor(ms / 60_000));
	if (min < 60) return `${min} min`;
	const h = Math.floor(min / 60);
	const r = min % 60;
	return r === 0 ? `${h}h` : `${h}h ${r}m`;
}

/** Labelled like the app's profile, so the example matches what a friend sees there. */
export function exampleTile(
	key: ProfileStatKey,
	stats: ProfileSelectedStats | undefined,
): { label: string; value: string | null } {
	const isYear = (stats?.period ?? "year") === "year";
	switch (key) {
		case "booksFinished":
			return {
				label: isYear ? "Finished this year" : "Books finished",
				value: stats?.booksFinished?.toLocaleString("en-US") ?? null,
			};
		case "wordsRead":
			return {
				label: isYear ? "Words this year" : "Words read",
				value: stats?.wordsRead?.toLocaleString("en-US") ?? null,
			};
		case "readingTime":
			return {
				label: isYear ? "Read this year" : "Reading time",
				value: stats?.readingTimeMs !== undefined ? formatDuration(stats.readingTimeMs) : null,
			};
		case "readingSpeed":
			return {
				label: "Reading speed",
				value: stats?.readingSpeedWpm !== undefined ? `${stats.readingSpeedWpm} wpm` : null,
			};
		case "currentStreak":
			return {
				label: "Day streak",
				value: stats?.currentStreakDays !== undefined ? String(stats.currentStreakDays) : null,
			};
	}
}

export function ProfileStatsPicker({
	profile,
	save,
}: {
	profile: OwnSocialProfile;
	save: (patch: UpdateSocialProfileBody) => void;
}) {
	const selected = profile.profileStats ?? [];
	const period = profile.profileStatsPeriod ?? "year";
	const isDisabled = !profile.showStats;
	const browserZone = browserTimeZone();
	const zone = profile.timeZone ?? browserZone ?? "UTC";

	// The saved selection drives the example, so it shows what friends get right now.
	const example = useQuery({
		queryKey: ["social", "own-profile-view", profile.userId, selected.join(","), period],
		queryFn: () => socialClient.profileView(profile.userId),
		enabled: !isDisabled && selected.length > 0,
		retry: 1,
	});

	const saveSelection = (patch: UpdateSocialProfileBody) =>
		save({
			...patch,
			...(browserZone && browserZone !== profile.timeZone ? { timeZone: browserZone } : {}),
		});
	const toggle = (key: ProfileStatKey, isOn: boolean) =>
		saveSelection({
			profileStats: PROFILE_STAT_KEYS.filter((k) => (k === key ? isOn : selected.includes(k))),
		});

	const stats = example.data?.sections.selectedStats;
	const isLoadingExample = example.isPending && !isDisabled;
	// Like the profile itself: a stat without data is left out, not shown empty.
	const tiles = selected
		.map((key) => exampleTile(key, stats))
		.filter((tile) => isLoadingExample || tile.value !== null);

	return (
		<fieldset
			className="space-y-3 py-3 disabled:opacity-60"
			disabled={isDisabled}
			aria-describedby="social-stats-zone"
		>
			<legend className="sr-only">Stats shown to friends</legend>
			<div className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
				{PROFILE_STAT_KEYS.map((key) => (
					<label key={key} className="flex cursor-pointer items-center gap-2 text-sm">
						<input
							type="checkbox"
							className="size-4 accent-primary"
							checked={selected.includes(key)}
							onChange={(e) => toggle(key, e.target.checked)}
						/>
						{STAT_LABELS[key]}
					</label>
				))}
			</div>
			{selected.includes("currentStreak") && (
				<p className="text-muted-foreground text-xs">
					A streak tells friends on which days you read.
				</p>
			)}

			<RadioGroup
				value={period}
				onValueChange={(v) =>
					PROFILE_STAT_PERIODS.includes(v as ProfileStatPeriod) &&
					saveSelection({ profileStatsPeriod: v as ProfileStatPeriod })
				}
				className="flex gap-4"
				aria-label="Period"
			>
				{PROFILE_STAT_PERIODS.map((p) => (
					<label
						key={p}
						htmlFor={`social-stats-period-${p}`}
						className="flex cursor-pointer items-center gap-2 text-sm"
					>
						<RadioGroupItem id={`social-stats-period-${p}`} value={p} />
						{PERIOD_LABELS[p]}
					</label>
				))}
			</RadioGroup>

			<div className="rounded-lg border border-border bg-card p-3">
				<p className="mb-2 text-muted-foreground text-xs">What friends see</p>
				{selected.length === 0 ? (
					<p className="text-muted-foreground text-sm">
						No stats selected. Friends see no reading stats and no milestones.
					</p>
				) : isLoadingExample || tiles.length > 0 ? (
					<dl className="grid grid-cols-2 gap-2 sm:grid-cols-3" aria-busy={isLoadingExample}>
						{tiles.map((tile) => (
							<div key={tile.label} className="rounded-md bg-muted/50 px-3 py-2">
								<dt className="text-muted-foreground text-xs">{tile.label}</dt>
								<dd className="font-semibold text-base tabular-nums">
									{tile.value ?? <span className="invisible">0</span>}
								</dd>
							</div>
						))}
					</dl>
				) : (
					<p className="text-muted-foreground text-sm">
						{isDisabled
							? "Reading stats are hidden, so friends see none."
							: "No synced reading for these stats yet."}
					</p>
				)}
				{example.isError && (
					<p className="mt-2 text-muted-foreground text-xs">Couldn't load your numbers.</p>
				)}
				<p className="mt-2 text-muted-foreground text-xs">
					A stat without data is left out for friends. Time, speed and streak need reading sessions
					synced from the app.
				</p>
			</div>

			<p id="social-stats-zone" className="text-muted-foreground text-xs">
				Periods and streaks count in {zone}. Friends never see your time zone.
			</p>
		</fieldset>
	);
}
