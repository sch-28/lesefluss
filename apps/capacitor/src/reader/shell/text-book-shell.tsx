import { PageHeader } from "@/components/app-shell/page-header";
import { readerFontFamilyFor, readerFontStack } from "@/hooks/use-appearance-settings";
import { ReaderAnnouncer } from "@/pages/reader/reader-announcer";
import { useLoadedReaderFont } from "@/pages/reader/use-loaded-reader-font";
import { useUpgradeOnOpen } from "@/pages/reader/use-upgrade-on-open";
import { queryHooks } from "@/services/db/hooks";
import type { Book } from "@/services/db/schema";
import { LoadStatus, useChapterGate } from "./chapter-gate";
import { ClassicReaderButton } from "./classic-reader-button";
import { RenderedBook } from "./rendered-book";
import type { RsvpRequest } from "./use-rsvp-start";

/** The text kind: ready once the book's text, its word index, the font and its images are in. */
export function TextBookShell({
	id,
	book,
	rsvpRequest,
}: {
	id: string;
	book: Book;
	rsvpRequest: RsvpRequest;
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
			{!ready && <PageHeader width="text" title={book.title} backTo="/tabs/library" />}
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
		</>
	);
}
