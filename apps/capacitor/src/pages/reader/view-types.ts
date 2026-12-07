/**
 * Shared imperative interface that scroll-view and page-view both expose
 * via forwardRef + useImperativeHandle. Lets the parent reader trigger
 * jumps from chapter / search / highlight-list interactions without
 * caring which view is mounted.
 */
export interface ReaderViewHandle {
	jumpTo(word: number): void;
	scrollBy?(pixels: number): void;
	/** Whether the reader's own input (keys, buttons, a press, an autoscroll) moved the list just now. */
	isReaderScrolling?(): boolean;
	/** Keeps a word being read aloud in view, moving only when it is about to leave it.
	 *  Returns true when it had to jump there, whose settle the caller must ignore. */
	followWord?(word: number): boolean;
	goNext?(): void;
	goPrev?(): void;
	/** An arrow key's page turn, towards a side of the screen (1 right): in a right-to-left book the left reads on. */
	goTowards?(side: 1 | -1): void;
}
