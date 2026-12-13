import { readerFontFamilyFor, readerFontStack } from "@/hooks/use-appearance-settings";
import { ReaderAnnouncer } from "@/pages/reader/reader-announcer";
import { useLoadedReaderFont } from "@/pages/reader/use-loaded-reader-font";
import { useUpgradeOnOpen } from "@/pages/reader/use-upgrade-on-open";
import { queryHooks } from "@/services/db/hooks";
import type { Book } from "@/services/db/schema";
import { useChapterGate } from "./chapter-gate";
import { LoadStatus } from "./load-status";
import { LoadingHeader } from "./reader-opening";
import { RenderedBook } from "./rendered-book";
import type { JumpRequest } from "./use-jump-start";
import type { RsvpRequest } from "./use-rsvp-start";

/** The text kind: ready once the book's text, its word index, the font and its images are in. */
export function TextBookShell({
	id,
	book,
	rsvpRequest,
	jumpRequest,
}: {
	id: string;
	book: Book;
	rsvpRequest: RsvpRequest;
	jumpRequest?: JumpRequest;
}) {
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
	const chapter = useChapterGate(book);

	const text = content?.content;
	const ready = text && wordIndex && font && (images || imagesFailed) && chapter.isReady;
	return (
		<>
			{!ready && <LoadingHeader book={book} />}
			<ReaderAnnouncer />
			{ready ? (
				<RenderedBook
					book={book}
					text={text}
					markup={content.markup ?? null}
					content={content}
					wordIndex={wordIndex}
					images={images ?? null}
					fontFamily={readerFontStack(font.family)}
					isBold={font.isBold}
					rsvpRequest={rsvpRequest}
					jumpRequest={jumpRequest}
				/>
			) : (
				<LoadStatus chapter={chapter} isError={isError} isEmpty={!!content && !text} />
			)}
		</>
	);
}
