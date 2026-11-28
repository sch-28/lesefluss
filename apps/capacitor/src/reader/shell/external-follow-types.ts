import type { PositionRow } from "../../services/db/queries/books";
import type { SaveSource } from "../../test-hooks/reader";

export type ExternalFollow = {
	/** A row newer than the reader may have seen: from the book query, a stale write, or a pull that
	 * skipped it (`isInDb` false: the DB still holds ours). `canOffer` false: the reader left, no toast. */
	consider(row: PositionRow | null, isInDb: boolean, canOffer?: boolean): void;
	/** The DB now holds `word`, written by this reader over the row at `over`: a row waiting at or below it is gone. */
	written(word: number, source: SaveSource, over: number): void;
	/** A push lowered the row's revision `from` to `to`. */
	lowered(from: number, to: number): void;
	/** A paired device stored `word` at `rev`: ahead, the caller moves there by `adoptDevice`; behind the reader's word it is kept off (part 2 §11.2 rule 5, I16b). */
	device(word: number, rev: number): "ahead" | "behind" | "seen";
	/** Moves the reader silently to a device's `word`, unless it read past it meanwhile. */
	adoptDevice(word: number): void;
	/** Keeps the reader's word and offers a device's `word` with Go there, unless it read past it meanwhile. */
	offerDevice(word: number): void;
};
