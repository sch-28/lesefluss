import { convertChapterHtml } from "@lesefluss/book-import/convert/chapter";
import {
	type Block,
	type BookMarkup,
	checkBookMarkup,
	projectBookMarkup,
	serializeBookMarkup,
	textOffset,
} from "@lesefluss/core";
import { type Align, matchOriginal, type StoredText } from "../book-upgrade/match";
import { alignOffThread } from "../sync/align-off-thread";

/** A line of only `*`, `~`, `•`, `·` or `#` (three or more), or a `⁂`: a scene break. */
const SCENE_BREAK_LINE = /^[ \t]*(?:(?:[*~•·#][ \t]*){3,}|⁂)[ \t]*$/gm;

/**
 * The markup of a fetched chapter's HTML, placed on its stored text: the
 * converter's text is aligned to the text the chapter keeps, the chapter's
 * tokenizer counts both, and a stretch the two do not share stays unstyled.
 * Null when the aligner refuses the pair or the projection does not hold.
 */
export async function deriveChapterMarkup(
	html: string,
	stored: StoredText,
	align: Align = alignOffThread,
): Promise<string | null> {
	const converted = await convertChapterHtml(html);
	const match = await matchOriginal(stored, converted.text, align);
	if (!match.ok) return null;
	const projected = projectBookMarkup(
		converted.markup,
		{ text: converted.text, index: match.originalIndex },
		{ text: stored.content, index: stored.wordIndex },
		match.runs,
	);
	if (!projected) return null;
	return serializeBookMarkup(withSceneBreaks(projected, stored.content));
}

/**
 * Scene breaks found in the stored text itself: an asterism has no word for
 * the projection to carry, so its paragraph does not survive it.
 */
function withSceneBreaks(markup: BookMarkup, content: string): BookMarkup {
	let blocks = markup.blocks;
	for (const line of content.matchAll(SCENE_BREAK_LINE)) {
		const start = line.index + (line[0].length - line[0].trimStart().length);
		const end = line.index + line[0].trimEnd().length;
		blocks = placeBlock(blocks, {
			kind: "sceneBreak",
			start: textOffset(start),
			end: textOffset(end),
		});
	}
	if (blocks === markup.blocks) return markup;
	const check = checkBookMarkup(JSON.parse(JSON.stringify({ ...markup, blocks })), content);
	return check.ok ? check.markup : markup;
}

/** `block` among `list` in text order, replacing what lies inside it; a leaf it falls inside keeps it out. */
function placeBlock(list: readonly Block[], block: Block): Block[] {
	const out: Block[] = [];
	let placed = false;
	for (const b of list) {
		const before = b.end <= block.start;
		const after = b.start >= block.end;
		if (before || after) {
			if (after && !placed) {
				out.push(block);
				placed = true;
			}
			out.push(b);
			continue;
		}
		if (b.start >= block.start && b.end <= block.end) continue;
		placed = true;
		out.push(b.children ? { ...b, children: placeBlock(b.children, block) } : b);
	}
	if (!placed) out.push(block);
	return out;
}
