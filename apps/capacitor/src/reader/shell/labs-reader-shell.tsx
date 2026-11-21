import type { WordIndex } from "@lesefluss/core";
import { Button } from "@lesefluss/ui/button";
import { type RefObject, useCallback, useRef, useState } from "react";
import { PageHeader } from "@/components/app-shell/page-header";
import { PageBody } from "@/components/page-body";
import { readerFontFamilyFor, readerFontStack } from "@/hooks/use-appearance-settings";
import { useLoadedReaderFont } from "@/pages/reader/use-loaded-reader-font";
import { queryHooks } from "@/services/db/hooks";
import { queries } from "@/services/db/queries";
import { setNewReaderOn } from "@/services/reader-labs";
import { acquireRenderer, BookRenderer } from "../book-renderer";
import { buildBookModel, sectionOfWord } from "../model/book-model";
import "../dom/reader.css";

/**
 * The labs reader's entry point. It writes no reading position, so turning the
 * labs setting off hands the book back to the legacy reader at its stored word.
 */
export default function LabsReaderShell({ id }: { id: string }) {
	const { data: book } = queryHooks.useBook(id);
	const { data: content, isError } = queryHooks.useBookContent(id);
	const { data: wordIndex } = queryHooks.useBookWordIndex(id);
	const { data: settings, isError: settingsFailed } = queryHooks.useSettings();
	const family = readerFontFamilyFor(settings?.readerFontFamily);
	const font = useLoadedReaderFont(settings || settingsFailed ? family : null, false);
	const scrollerRef = useRef<HTMLDivElement>(null);

	const text = content?.content;
	const ready = book && text && wordIndex && font;
	return (
		<div
			ref={scrollerRef}
			className="flex h-dvh flex-col overflow-y-auto bg-background"
			data-testid="labs-reader"
			data-book-id={id}
		>
			<PageHeader width="text" title={book?.title ?? "Labs reader"} backTo="/tabs/library" />
			<PageBody width="text" className="flex-1">
				{ready ? (
					<RenderedBook
						bookId={id}
						text={text}
						markup={content.markup ?? null}
						wordIndex={wordIndex}
						startWord={book.wordPosition}
						fontFamily={readerFontStack(family)}
						scrollerRef={scrollerRef}
					/>
				) : (
					<p className="py-6 text-muted-foreground text-sm" role="status">
						{isError
							? "This book's text could not be loaded."
							: content && !text
								? "This book has no text to show."
								: "Loading…"}
					</p>
				)}
				<div className="flex justify-center py-6">
					<Button variant="outline" onClick={() => setNewReaderOn(false)}>
						Use the classic reader
					</Button>
				</div>
			</PageBody>
		</div>
	);
}

interface RenderedBookProps {
	bookId: string;
	text: string;
	markup: string | null;
	wordIndex: WordIndex;
	startWord: number;
	fontFamily: string | undefined;
	scrollerRef: RefObject<HTMLDivElement | null>;
}

/**
 * React renders only the frame. The section DOM belongs to a renderer kept
 * per book outside React, which the ref callback attaches, so a remount gets
 * the same renderer and DOM back.
 */
function RenderedBook(props: RenderedBookProps) {
	const latest = useRef(props);
	latest.current = props;
	const rendererRef = useRef<BookRenderer | null>(null);
	const [section, setSection] = useState<{ index: number; count: number } | null>(null);
	const key = `${props.bookId}:${props.text.length}:${props.markup?.length ?? 0}`;

	const attach = useCallback(
		(el: HTMLDivElement | null) => {
			if (!el) return;
			const { renderer, release } = acquireRenderer(key, () => {
				const { bookId, text, markup, wordIndex } = latest.current;
				return new BookRenderer(buildBookModel(text, markup, wordIndex), {
					loadImage: (image) => queries.getBookImageData(bookId, image),
				});
			});
			renderer.attach(el);
			const index =
				renderer.sectionIndex ?? sectionOfWord(renderer.model, latest.current.startWord).index;
			renderer.show(index);
			rendererRef.current = renderer;
			setSection({ index, count: renderer.model.sections.length });
			return () => {
				renderer.detach(el);
				rendererRef.current = null;
				release();
			};
		},
		[key],
	);

	const go = (delta: number) => {
		const renderer = rendererRef.current;
		if (!renderer || !section) return;
		const index = Math.min(Math.max(section.index + delta, 0), section.count - 1);
		renderer.show(index);
		setSection({ index, count: section.count });
		props.scrollerRef.current?.scrollTo({ top: 0 });
	};

	return (
		<>
			<div ref={attach} data-testid="labs-reader-text" style={{ fontFamily: props.fontFamily }} />
			{section && section.count > 1 && (
				<nav className="flex items-center justify-between gap-3 pt-6" aria-label="Sections">
					<Button variant="outline" disabled={section.index === 0} onClick={() => go(-1)}>
						Previous section
					</Button>
					<span className="text-muted-foreground text-sm">
						{section.index + 1} / {section.count}
					</span>
					<Button
						variant="outline"
						disabled={section.index === section.count - 1}
						onClick={() => go(1)}
					>
						Next section
					</Button>
				</nav>
			)}
		</>
	);
}
