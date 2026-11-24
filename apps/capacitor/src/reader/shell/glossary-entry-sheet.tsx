import type { WordIndex } from "@lesefluss/core";
import { useMemo } from "react";
import { useTheme } from "@/contexts/theme-context";
import GlossaryEntryModal from "@/pages/reader/glossary-entry-modal";
import {
	findFirstMention,
	findNextMention,
	getMentionContext,
} from "@/pages/reader/use-glossary-decorations";
import type { GlossaryEditor } from "@/pages/reader/use-glossary-editor";

export type GlossaryInput = {
	editor: GlossaryEditor;
	paragraphs: string[];
	paragraphOffsets: number[];
	wordIndex: WordIndex;
};

type Props = GlossaryInput & {
	bookId: string;
	viewWord: number;
	/** A jump preview: the saved position stays until the user reads there. */
	goToWord: (word: number) => void;
	onCloseAutoFocus: (event: Event) => void;
};

/** The classic reader's glossary entry drawer; a mention jump lands as a preview. */
export function GlossaryEntrySheet({
	editor,
	paragraphs,
	paragraphOffsets,
	wordIndex,
	...props
}: Props) {
	const { theme } = useTheme();
	const { entry } = editor;
	const context = useMemo(
		() => (entry ? getMentionContext(entry.label, paragraphs) : null),
		[entry, paragraphs],
	);
	const jump = (word: number | null) => {
		if (word !== null) props.goToWord(word);
	};
	return (
		<GlossaryEntryModal
			entry={entry}
			currentBookId={props.bookId}
			firstMentionContext={context}
			onClose={editor.close}
			onSave={editor.save}
			onDelete={editor.remove}
			onJumpFirst={(label) =>
				jump(findFirstMention(label, paragraphs, paragraphOffsets, wordIndex))
			}
			onJumpNext={(label) =>
				jump(findNextMention(label, props.viewWord, paragraphs, paragraphOffsets, wordIndex))
			}
			theme={theme}
			onCloseAutoFocus={props.onCloseAutoFocus}
		/>
	);
}
