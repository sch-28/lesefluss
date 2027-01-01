import { actionList } from "./action-list";
import { useAmbienceAction } from "./ambience-action";
import type { HeaderProps } from "./reader-header";
import { bookmarkState, wordActions } from "./word-actions";

const noop = () => {};
const slot = (onSelect: (() => void) | null, isReady: boolean) => ({
	onSelect: onSelect ?? noop,
	disabled: !isReady || !onSelect,
});

function pageActions({ isReady, ...props }: HeaderProps) {
	const { drawing, pageComment: comment, pageBookmark: bookmark, onSearch } = props;
	return {
		draw: drawing && slot(drawing.start, isReady),
		comment: comment && {
			...slot(comment.toggle, isReady && comment.isReady),
			isPressed: comment.isPlacing,
		},
		bookmark: bookmark && {
			...slot(bookmark.toggle, isReady),
			...bookmarkState(bookmark.isOnScreen),
		},
		search: onSearch === undefined ? null : slot(onSearch, isReady),
	};
}

/** The open book's actions, for its header and ⋯. */
export function useReaderActions(props: HeaderProps) {
	const { words, isReady, appearance } = props;
	return actionList(!words, {
		appearance: { onSelect: () => appearance.setOpen(!appearance.isOpen), disabled: false },
		contents: {
			...slot(props.onContents, isReady),
			isPressed: props.isContentsOpen,
			isActive: props.isContentsOpen,
		},
		...(words ? wordActions(words, !isReady) : pageActions(props)),
		ambience: useAmbienceAction(),
	});
}
