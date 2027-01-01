import { HeaderAction } from "@lesefluss/ui/header-action";
import { cn } from "@lesefluss/ui/utils";
import { PanelRightDashed, X } from "lucide-react";
import { type Ref, useState } from "react";
import { createPortal } from "react-dom";
import { useHighlightShareSheet } from "@/components/share-card/highlight-share-sheet";
import {
	type AnnotationsData,
	AnnotationsPanel,
	annotationTabs,
} from "@/pages/reader/annotations-panel";
import { PaneResizeHandle } from "./pane-resize-handle";
import type { ReaderPaneState } from "./reader-pane-prefs";
import type { PaneControls } from "./use-pane-controls";

const PANE_SELECTOR = "[data-reader-pane]";

export const isFocusInPane = () => !!document.activeElement?.closest(PANE_SELECTOR);

/** The pane's room beside the text, held from the first frame so the book is laid out once; `ReaderPane` fills it. */
export function ReaderPaneSlot({
	pane,
	hasTopInset = false,
	ref,
}: {
	pane: ReaderPaneState;
	/** In fullscreen no header stands over the pane. */
	hasTopInset?: boolean;
	ref?: Ref<HTMLElement>;
}) {
	if (!pane.isOpen) return null;
	return (
		<aside
			ref={ref}
			aria-label="Contents and annotations"
			className={cn("relative shrink-0 bg-popover", hasTopInset && "pt-[var(--safe-top)]")}
			style={{ width: pane.widthPx }}
			data-reader-pane
			data-testid="reader-pane"
		/>
	);
}

/** Contents and annotations beside the text. They stay open while reading and after a jump. */
export function ReaderPane({
	slot,
	pane,
	data,
	onDone,
}: {
	slot: HTMLElement;
	pane: PaneControls;
	data: AnnotationsData;
	/** Hands the keys back to the book. */
	onDone: () => void;
}) {
	// While it is dragged only this box follows the pointer, over the text: the book reflows once, on release.
	const [dragPx, setDragPx] = useState<number | null>(null);
	const share = useHighlightShareSheet(data.highlights.length > 0);
	const { tabs, initialTab, title } = annotationTabs(data, pane.tab);
	const tab = tabs.find(({ value }) => value === pane.tab)?.value ?? initialTab;
	return (
		<>
			{createPortal(
				<div
					className="absolute inset-y-0 right-0 flex flex-col border-border border-l bg-popover text-popover-foreground"
					style={{ width: dragPx ?? pane.widthPx }}
				>
					<PaneResizeHandle
						widthPx={dragPx ?? pane.widthPx}
						onDrag={setDragPx}
						onCommit={(widthPx) => {
							setDragPx(null);
							if (widthPx !== pane.widthPx) pane.resize(widthPx);
						}}
					/>
					<div className="flex items-center gap-2 py-2 pr-2 pl-4">
						<h2 className="m-0 min-w-0 flex-1 truncate font-semibold text-base">{title}</h2>
						<HeaderAction
							onClick={pane.unpin}
							aria-label="Unpin (open as a drawer)"
							title="Unpin (open as a drawer)"
						>
							<PanelRightDashed />
						</HeaderAction>
						<HeaderAction
							onClick={() => {
								pane.close();
								onDone();
							}}
							aria-label="Close pane"
							title="Close pane"
						>
							<X />
						</HeaderAction>
					</div>
					<AnnotationsPanel
						{...data}
						tab={tab}
						onTab={pane.setTab}
						onDone={onDone}
						share={share}
						followsChapter
					/>
				</div>,
				slot,
			)}
			{share.sheet}
		</>
	);
}
