import { DEFAULT_SETTINGS, timeLeftWpm } from "@lesefluss/core";
import { type CSSProperties, type ReactNode, useCallback, useEffect, useState } from "react";
import { useTheme } from "@/contexts/theme-context";
import { bookWordTotal } from "@/pages/reader/use-heal-word-count";
import { queryHooks } from "@/services/db/hooks";
import type { Book } from "@/services/db/schema";
import { statusLineFor } from "@/services/reader-status-line";
import type { BookOutline } from "../outline";
import type { LayoutView } from "../use-layout-view";
import { StatusLine } from "./status-line";
import { pageStatus, type StatusValues, textStatus } from "./status-values";

/** A relayout changes the page layout's screens without a word change, so the facts are polled. */
const POLL_MS = 300;

function useStatusSettings() {
	const { data: settings } = queryHooks.useSettings();
	const { isEinkMode } = useTheme();
	const wpm = settings?.wpm ?? DEFAULT_SETTINGS.WPM;
	return { ...statusLineFor(settings), wpm, isEink: isEinkMode };
}

const NOTHING: StatusValues = { page: null, percent: null, chapterLeft: null, chapterTitle: null };

const sameValues = (a: StatusValues, b: StatusValues) =>
	a.page === b.page &&
	a.percent === b.percent &&
	a.chapterLeft === b.chapterLeft &&
	a.chapterTitle === b.chapterTitle;

/** `read` gives null while the view is between words; the line keeps what it shows. */
function usePolled(read: () => StatusValues | null, isOn: boolean) {
	const [values, setValues] = useState(() => (isOn ? (read() ?? NOTHING) : NOTHING));
	useEffect(() => {
		if (!isOn) return;
		const poll = () => {
			const next = read();
			if (next) setValues((shown) => (sameValues(shown, next) ? shown : next));
		};
		poll();
		const timer = setInterval(poll, POLL_MS);
		return () => clearInterval(timer);
	}, [read, isOn]);
	return values;
}

/** `.reader-nav-room` grows by the line's height while this is in it, so the text ends above the line. */
function StatusRoom({ columnPx, children }: { columnPx?: number; children: ReactNode }) {
	const column = columnPx ? ({ "--reader-column": `${columnPx}px` } as CSSProperties) : undefined;
	return (
		<div className="reader-status-room" style={column}>
			{children}
		</div>
	);
}

/**
 * The status line over a text view, before its bar; it reads the view and never
 * moves it. Over a resting bar, or in its own row above an open one (several columns).
 */
export function WithTextStatus({
	book,
	outline,
	viewWord,
	view,
	isShown,
	nav,
}: {
	book: Pick<Book, "id" | "wordCount">;
	outline: Pick<BookOutline, "wordCount" | "chapters">;
	viewWord: number | null;
	view: Pick<LayoutView, "pagesIn"> | null;
	isShown: boolean;
	/** The bar: after the line, so the open bar lies over it. */
	nav: ReactNode;
}) {
	const settings = useStatusSettings();
	const speedModel = queryHooks.useStatsSpeedModel();
	// Off RSVP the pace is the book's own, whatever the layout.
	const paceWpm = timeLeftWpm(speedModel.data, book.id, "scroll", settings.wpm);
	const pagesIn = view?.pagesIn ?? null;
	const { chapters } = outline;
	const wordCount = bookWordTotal(book.wordCount, outline.wordCount);
	const read = useCallback(
		() => textStatus({ word: viewWord ?? 0, wordCount, chapters, pagesIn, paceWpm }),
		[viewWord, wordCount, chapters, pagesIn, paceWpm],
	);
	const isOn = settings.isOn && isShown;
	const values = usePolled(read, isOn && viewWord !== null);
	return (
		<>
			{isOn && (
				// The room is there before the view tells a word, so the book is laid out once, in the height it keeps.
				<StatusRoom>
					<StatusLine
						items={settings.items}
						values={viewWord === null ? NOTHING : values}
						isEink={settings.isEink}
						turn={`${viewWord}`}
					/>
				</StatusRoom>
			)}
			{nav}
		</>
	);
}

type PageInput = Omit<Parameters<typeof pageStatus>[0], "wordCount" | "chapters"> & {
	outline: Pick<BookOutline, "wordCount" | "chapters">;
	/** The page column's width in px, which the line keeps to. */
	column: number;
};

/** The status line over a page view, or null while it is off. */
export function usePageStatusLine({ outline, column, ...input }: PageInput) {
	const settings = useStatusSettings();
	if (!settings.isOn) return null;
	const { wordCount, chapters } = outline;
	return (
		<StatusRoom columnPx={column}>
			<StatusLine
				items={settings.items}
				values={pageStatus({ ...input, wordCount, chapters })}
				isEink={settings.isEink}
				turn={`${input.page}`}
			/>
		</StatusRoom>
	);
}
