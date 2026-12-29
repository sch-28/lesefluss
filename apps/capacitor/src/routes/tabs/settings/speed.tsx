import {
	bookPace,
	DEFAULT_SETTINGS,
	SPEED_WINDOWS,
	type SpeedModel,
	type SpeedWindow,
} from "@lesefluss/core";
import { RadioGroup, RadioGroupItem } from "@lesefluss/ui/radio-group";
import { cn } from "@lesefluss/ui/utils";
import { createFileRoute } from "@tanstack/react-router";
import { Gauge } from "lucide-react";
import { PageHeader } from "@/components/app-shell/page-header";
import { CARD } from "@/components/card";
import { PageBody } from "@/components/page-body";
import { ReservedCard } from "@/components/reserved-card";
import { SettingsSection } from "@/components/settings/settings-section";
import { WINDOW_LABELS } from "@/components/speed-chip/speed-chip-model";
import { SpeedTestButton } from "@/components/speed-test-button";
import { useContinueReading } from "@/hooks/use-continue-reading";
import { queryHooks } from "@/services/db/hooks";
import { formatDuration } from "@/utils/date-utils";
import { estimateMinutesLeft, formatReadingTime } from "@/utils/reading-time";

export const Route = createFileRoute("/tabs/settings/speed")({
	component: SpeedSettings,
});

const WINDOW_HINTS: Record<SpeedWindow, string> = {
	recent: "Your latest sittings. Follows today's form.",
	"30d": "A steadier average over the past month.",
	all: "Every sitting since you started.",
};

function SpeedSettings() {
	const settings = queryHooks.useSettings();
	const save = queryHooks.useSaveSettings();
	// The radio follows the tap at once; the setting itself lands after the write.
	const window: SpeedWindow =
		(save.isPending ? save.variables?.speedWindow : undefined) ??
		settings.data?.speedWindow ??
		DEFAULT_SETTINGS.SPEED_WINDOW;

	return (
		<div className="bg-background">
			<PageHeader width="text" title="Speed & estimates" icon={Gauge} />
			<PageBody width="text">
				<SettingsSection title="Window">
					<RadioGroup
						aria-label="Speed window"
						value={window}
						onValueChange={(next) => {
							if (next !== window) save.mutate({ speedWindow: next as SpeedWindow });
						}}
						className="gap-0 divide-y divide-border"
						data-testid="speed-window-options"
					>
						{SPEED_WINDOWS.map((w) => (
							<label
								key={w}
								htmlFor={`speed-window-${w}`}
								className="flex min-h-14 cursor-pointer items-center gap-3 px-4 py-2"
							>
								<RadioGroupItem id={`speed-window-${w}`} value={w} className="size-5" />
								<span className="min-w-0 flex-1">
									<span className="block text-foreground text-sm">{WINDOW_LABELS[w]}</span>
									<span className="block text-muted-foreground text-xs">{WINDOW_HINTS[w]}</span>
								</span>
							</label>
						))}
					</RadioGroup>
				</SettingsSection>
				<p className="m-0 mt-2 px-4 text-muted-foreground text-xs">
					Your speed and every time estimate in the app use the sittings from this span.
				</p>
				<SpeedPreview />
			</PageBody>
		</div>
	);
}

function SpeedPreview() {
	const model = queryHooks.useStatsSpeedModel();
	// The same queries useContinueReading reads: until they land, nobody knows whether the
	// card has a book row, so no height could be reserved for it.
	const lastReadId = queryHooks.useLastReadBookId();
	const lastRead = queryHooks.useBook(lastReadId.data ?? "");
	const continueReading = useContinueReading();
	const book = continueReading?.book;
	const data = model.data;
	/** The book's row at a pace; a finished book or one of pages has none. */
	const bookLeftAt = (wpm: number) => {
		const minutes = book ? estimateMinutesLeft(book, wpm) : null;
		return book && minutes !== null ? { title: book.title, minutes } : null;
	};
	if (lastReadId.isPending || (lastReadId.data && lastRead.isPending)) return null;
	return (
		<div className="mt-3 px-4">
			<ReservedCard
				isPending={!data}
				shape={<PreviewCard wpm={250} source="default" activeMs={0} bookLeft={bookLeftAt(250)} />}
			>
				{data && (
					<div data-testid="speed-preview">
						<PreviewCard
							{...data.reading}
							bookLeft={book ? bookLeftAt(bookPace(data, book.id).wpm) : null}
						/>
					</div>
				)}
			</ReservedCard>
			<SpeedTestButton className="mt-3" />
		</div>
	);
}

function PreviewCard({
	wpm,
	source,
	activeMs,
	bookLeft,
}: Pick<SpeedModel["reading"], "wpm" | "source" | "activeMs"> & {
	bookLeft: { title: string; minutes: number } | null;
}) {
	return (
		<div className={cn(CARD, "@container flex flex-col gap-2")}>
			<div className="text-muted-foreground text-sm">Preview with this window</div>
			<div className="font-semibold text-2xl tabular-nums">{wpm} wpm</div>
			{bookLeft && (
				<div className="flex @max-[16rem]:flex-col justify-between gap-x-3 text-sm">
					<span className="wrap-anywhere min-w-0 @min-[16rem]:truncate">{bookLeft.title}</span>
					<b className="shrink-0 font-medium tabular-nums">
						{formatReadingTime(bookLeft.minutes)} left
					</b>
				</div>
			)}
			{/* Two parts for every source: where they stack, the card's height must not depend on it. */}
			<div
				className={cn(
					"flex @max-[16rem]:flex-col text-muted-foreground text-sm",
					source === "default" ? "gap-x-1" : "justify-between gap-x-3",
				)}
			>
				<span>Based on</span>{" "}
				{source === "default" ? (
					<span>the average reader</span>
				) : (
					<b className="font-medium tabular-nums">
						{source === "test" ? "your speed test" : `${formatDuration(activeMs)} of reading`}
					</b>
				)}
			</div>
		</div>
	);
}
