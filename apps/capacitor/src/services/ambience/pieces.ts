import { testPieces } from "../../test-hooks/ambience";
import manifest from "./pieces.json";

/** Off, the app ships without piano music: no Music group, no download. */
export const IS_PIANO_ON: boolean = true;

/** One piano recording, served by the catalog as `/music/<hash>.mp3`. */
export interface PianoPiece {
	id: string;
	composer: string;
	title: string;
	performer: string;
	/** Who published the recording and asks to be credited. */
	publisher?: string;
	licence: string;
	licenceUrl: string;
	/** Where the recording was published. */
	page: string;
	/** What was done to the recording, which CC BY asks to state. */
	changes: string;
	original: { download: string; sha256: string };
	hash: string;
	bytes: number;
	seconds: number;
	lufs: number;
	rangeLu: number;
	truePeakDb: number;
	/** Byte ranges in the file, each a complete MP3 for the piece player. */
	segments: { offset: number; bytes: number }[];
}

/** Every piece in the manifest, written by scripts/build-music.mjs. */
export const PIECE_CANDIDATES: PianoPiece[] = manifest.pieces;

/** Nothing while piano is off or the manifest is a draft. */
export const offeredPieces = (isOn: boolean, isDraft: boolean): PianoPiece[] =>
	isOn && !isDraft ? PIECE_CANDIDATES : [];

/** What the app offers and credits. */
export const PIANO_PIECES =
	(import.meta.env.DEV ? testPieces() : null) ?? offeredPieces(IS_PIANO_ON, manifest.draft);

export function pieceCredit(piece: PianoPiece): string {
	const published = piece.publisher ? `, published by ${piece.publisher}` : "";
	return [
		`${piece.composer}: ${piece.title}`,
		`Played by ${piece.performer}${published}`,
		piece.page,
		`${piece.licence}: ${piece.licenceUrl}`,
		`Changes: ${piece.changes}`,
	].join("\n");
}
