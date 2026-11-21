import type { WordIndex } from "@lesefluss/core";
import { Button } from "@lesefluss/ui/button";
import { useEffect, useRef, useState } from "react";
import { PageHeader } from "@/components/app-shell/page-header";
import {
	readerFontFamilyFor,
	readerFontStack,
	useAppearanceSettings,
} from "@/hooks/use-appearance-settings";
import { useLoadedReaderFont } from "@/pages/reader/use-loaded-reader-font";
import { queryHooks } from "@/services/db/hooks";
import { queries } from "@/services/db/queries";
import { setNewReaderOn } from "@/services/reader-labs";
import { acquireRenderer, BookRenderer } from "../book-renderer";
import type { ReaderLayout } from "../layouts/layout";
import { positionViewOf } from "../layouts/layout";
import { createPageLayout } from "../layouts/page-layout";
import { createScrollLayout } from "../layouts/scroll-layout";
import { buildBookModel } from "../model/book-model";
import { createPositionController, type PositionController } from "../position/controller";
import type { SaveWriter } from "../position/save-writer";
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

	const text = content?.content;
	const ready = book && text && wordIndex && font;
	return (
		<div className="flex h-dvh flex-col bg-background" data-testid="labs-reader" data-book-id={id}>
			<PageHeader width="text" title={book?.title ?? "Labs reader"} backTo="/tabs/library" />
			{ready ? (
				<RenderedBook
					bookId={id}
					text={text}
					markup={content.markup ?? null}
					wordIndex={wordIndex}
					startWord={book.wordPosition}
					fontFamily={readerFontStack(family)}
				/>
			) : (
				<p className="flex-1 px-4 py-6 text-muted-foreground text-sm" role="status">
					{isError
						? "This book's text could not be loaded."
						: content && !text
							? "This book has no text to show."
							: "Loading…"}
				</p>
			)}
			<div className="flex justify-center py-3">
				<Button variant="outline" onClick={() => setNewReaderOn(false)}>
					Use the classic reader
				</Button>
			</div>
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
}

/** Labs saves nothing yet: the legacy reader keeps the stored word until LESE-92.13 wires the writer. */
const discardingWriter: SaveWriter = {
	save() {},
	flush: async () => true,
	adopt() {},
	dispose: async () => {},
};

/** Stand-in for the per-book reader session (LESE-92.13): a remount keeps the kept word. */
const controllers = new WeakMap<BookRenderer, PositionController>();

function controllerFor(renderer: BookRenderer, startWord: number) {
	let controller = controllers.get(renderer);
	if (!controller) {
		controller = createPositionController({
			word: startWord,
			wordCount: renderer.model.wordChars.length,
			writer: discardingWriter,
		});
		controllers.set(renderer, controller);
	}
	return controller;
}

/**
 * React renders only the frame. The section DOM belongs to a renderer kept
 * per book outside React, and the layout on it is rebuilt only when the mode
 * changes; the controller re-shows its kept word in the new layout.
 */
function RenderedBook(props: RenderedBookProps) {
	const latest = useRef(props);
	latest.current = props;
	const hostRef = useRef<HTMLDivElement>(null);
	const layoutRef = useRef<ReaderLayout | null>(null);
	const appearance = useAppearanceSettings();
	const { paginationStyle, pageTurnAnimation, fontSize, margin } = appearance;
	const [ready, setReady] = useState(false);
	const key = `${props.bookId}:${props.text.length}:${props.markup?.length ?? 0}`;

	useEffect(() => {
		const host = hostRef.current;
		if (!host) return;
		const { renderer, release } = acquireRenderer(key, () => {
			const { bookId, text, markup, wordIndex } = latest.current;
			return new BookRenderer(buildBookModel(text, markup, wordIndex), {
				loadImage: (image) => queries.getBookImageData(bookId, image),
			});
		});
		const controller = controllerFor(renderer, latest.current.startWord);
		const layout =
			paginationStyle === "page"
				? createPageLayout(renderer, { margin, animate: pageTurnAnimation })
				: createScrollLayout(renderer);
		layout.render(host);
		const stopInput = layout.onUserNavigate(controller);
		const detach = controller.attach(positionViewOf(layout));
		layoutRef.current = layout;
		setReady(true);
		return () => {
			stopInput();
			detach();
			layout.destroy();
			layoutRef.current = null;
			release();
		};
	}, [key, paginationStyle, pageTurnAnimation, margin]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: the text settings are what changed the layout
	useEffect(() => {
		layoutRef.current?.relayout();
	}, [fontSize, props.fontFamily]);

	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<div
				ref={hostRef}
				className="min-h-0 flex-1"
				data-testid="labs-reader-text"
				data-layout={ready ? paginationStyle : undefined}
				style={{ fontFamily: props.fontFamily, fontSize }}
			/>
			<nav className="flex items-center justify-center gap-3 pt-3" aria-label="Layout">
				<Button
					variant="outline"
					onClick={() =>
						appearance.setPaginationStyle(paginationStyle === "page" ? "scroll" : "page")
					}
				>
					{paginationStyle === "page" ? "Scroll layout" : "Page layout"}
				</Button>
				<Button
					variant="outline"
					aria-label="Smaller text"
					onClick={() => appearance.adjustFontSize(-2)}
				>
					A−
				</Button>
				<Button
					variant="outline"
					aria-label="Larger text"
					onClick={() => appearance.adjustFontSize(2)}
				>
					A+
				</Button>
			</nav>
		</div>
	);
}
