import { useEffect } from "react";
import { NotFound } from "@/components/app-shell/not-found";
import { PageHeader } from "@/components/app-shell/page-header";
import { useSyncContext } from "@/contexts/sync-context-value";
import { useTheme } from "@/contexts/theme-context";
import { readerFontFamilyFor, readerFontStack } from "@/hooks/use-appearance-settings";
import { ReaderAnnouncer } from "@/pages/reader/reader-announcer";
import { useLoadedReaderFont } from "@/pages/reader/use-loaded-reader-font";
import { useUpgradeOnOpen } from "@/pages/reader/use-upgrade-on-open";
import { holdBookText } from "@/services/book-text-holds";
import { queryHooks } from "@/services/db/hooks";
import { LoadStatus, useChapterGate } from "./chapter-gate";
import { ClassicReaderButton } from "./classic-reader-button";
import { RenderedBook } from "./rendered-book";
import { useRsvpRequest } from "./use-rsvp-start";
import "../dom/reader.css";

/** The labs reader's entry point; it saves the position the legacy reader opens at. */
export default function LabsReaderShell({
	id,
	isRsvpStart = false,
}: {
	id: string;
	isRsvpStart?: boolean;
}) {
	// A pull that swaps the text waits until the reader lets go; an upgrade is refused meanwhile (§17 N13b).
	useEffect(() => holdBookText(id), [id]);
	const { data: book, isPending: isBookPending } = queryHooks.useBook(id);
	const { isSyncing } = useSyncContext();
	const { data: content, isError } = queryHooks.useBookContent(id);
	const { data: wordIndex } = queryHooks.useBookWordIndex(id);
	useUpgradeOnOpen(book, content, !!wordIndex);
	const { data: images, isError: imagesFailed } = queryHooks.useBookImages(id);
	const { data: settings, isError: settingsFailed } = queryHooks.useSettings();
	const family = readerFontFamilyFor(settings?.readerFontFamily);
	const font = useLoadedReaderFont(
		settings || settingsFailed ? family : null,
		settings?.readerBold ?? false,
	);
	const { theme } = useTheme();
	const chapter = useChapterGate(book);
	const rsvpRequest = useRsvpRequest(isRsvpStart);

	const text = content?.content;
	const ready = book && text && wordIndex && font && (images || imagesFailed) && chapter.isReady;
	if (!book && !isBookPending && !isSyncing)
		return (
			<NotFound
				title="Book not found"
				message="This book is no longer in your library."
				backLabel="Back to library"
				backTo="/tabs/library"
			/>
		);
	return (
		<div
			className={`reader-theme-${theme} flex h-dvh flex-col bg-background`}
			data-testid="labs-reader"
			data-book-id={id}
		>
			{!ready && (
				<PageHeader width="text" title={book?.title ?? "Labs reader"} backTo="/tabs/library" />
			)}
			<ReaderAnnouncer />
			{ready ? (
				<RenderedBook
					book={book}
					text={text}
					markup={content.markup ?? null}
					content={content}
					wordIndex={wordIndex}
					images={images ?? []}
					fontFamily={readerFontStack(font.family)}
					isBold={font.isBold}
					rsvpRequest={rsvpRequest}
				/>
			) : (
				<>
					<LoadStatus chapter={chapter} isError={isError} isEmpty={!!content && !text} />
					<ClassicReaderButton />
				</>
			)}
		</div>
	);
}
