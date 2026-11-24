import { useRouter } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useIsForeground } from "@/hooks/use-is-foreground";
import {
	BuddyReadMarkers,
	useBuddyReadMarkers,
	type useRunningBuddyRead,
} from "@/pages/reader/buddy-read-markers";
import { GoalChip } from "@/pages/reader/goal-chip";
import { useLiveReading } from "@/pages/reader/live-board";
import { LiveWpm } from "@/pages/reader/live-wpm";
import type { ReadingSessionMode } from "@/pages/reader/session-tracker";
import { readingTimeWpm } from "@/pages/reader/time-left";
import type { useReaderGoal } from "@/pages/reader/use-reader-goal";
import { queryHooks } from "@/services/db/hooks";
import type { Book } from "@/services/db/schema";
import { useIsOnline } from "@/services/social/cache";
import type { PositionController } from "../position/controller";
import { MarkersAtMyWord } from "./markers-at-my-word";

export type ProgressExtras = {
	label: ReactNode;
	/** Collapsed to the classic reader's dots while the bar rests on the text. */
	markers: (isCollapsed: boolean) => ReactNode;
	/** The pace the time left is estimated at; null when the reader shows none. */
	timeLeftWpm: number | null;
	/** On the open bar, as the classic reader's ticks; at rest only while one holds the focus. */
	ticks: ReactNode;
};

type Input = {
	book: Book;
	running: ReturnType<typeof useRunningBuddyRead>;
	controller: PositionController | undefined;
	wordCount: number;
	goal: Pick<ReturnType<typeof useReaderGoal>, "goalPlan" | "goalToday">;
	mode: ReadingSessionMode;
	isListening: boolean;
	dialWpm: number | null;
	getRate: () => number | null;
};

/**
 * The classic reader's additions to the progress bar: the buddy read's markers
 * and who reads it now, the time left's pace, the live wpm and the goal chip.
 */
export function useProgressExtras({ book, controller, goal, mode, isListening, ...input }: Input) {
	const router = useRouter();
	const { data: settings } = queryHooks.useSettings();
	const speedModel = queryHooks.useStatsSpeedModel();
	const liveRead = input.running?.status === "in_progress" ? input.running : null;
	const live = useLiveReading({
		buddyReadId: liveRead?.id ?? null,
		getPosition: () => controller?.word() ?? null,
		mode: isListening ? "listen" : mode,
		dialWpm: input.dialWpm,
		isForeground: useIsForeground(),
		isOnline: useIsOnline(),
		contentRev: book.contentRev,
	});
	const buddy = useBuddyReadMarkers(liveRead?.id ?? null, input.wordCount, live, book.contentRev);
	const readingNow = buddy.markers.filter((m) => m.live).length;
	const { goalPlan, goalToday } = goal;
	const label = (
		<>
			<LiveWpm settings={settings} mode={mode} isListening={isListening} getRate={input.getRate} />
			{readingNow > 0 && (
				<>
					{" · "}
					<span className="reader-buddy-live-dot" /> {readingNow} reading
				</>
			)}
			{goalPlan && goalToday && (
				<>
					{" · "}
					<GoalChip
						plan={goalPlan}
						today={goalToday}
						onOpenDetails={() => router.navigate({ href: `/tabs/library/book/${book.id}` })}
					/>
				</>
			)}
		</>
	);
	const markers = (isCollapsed: boolean) => (
		<MarkersAtMyWord controller={controller} fallbackWord={book.wordPosition}>
			{(myWord) => (
				<BuddyReadMarkers
					markers={buddy.markers}
					myWord={myWord}
					approximate={buddy.approximate}
					isCollapsed={isCollapsed}
				/>
			)}
		</MarkersAtMyWord>
	);
	const timeLeftWpm = readingTimeWpm(settings, speedModel.data, book.id, mode);
	return { label, markers, timeLeftWpm } satisfies Omit<ProgressExtras, "ticks">;
}
