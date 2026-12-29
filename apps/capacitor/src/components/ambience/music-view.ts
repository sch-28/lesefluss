import { MUSIC_ERRORS, type MusicState } from "@/services/ambience/music";
import { PIANO_PIECES, type PianoPiece } from "@/services/ambience/pieces";
import { formatBytePair } from "@/utils/format-bytes";

/** What the rest of the mixer has to know of the music; `null` hides the Music group. */
export type MusicPresence = "unknown" | "missing" | "downloading" | "here" | null;

export type MusicAside =
	| { kind: "run"; amount: string | null; isCancelling: boolean }
	| { kind: "rest"; bytes: number }
	| { kind: "retry" };

export type MusicAction =
	| { kind: "download"; bytes: number; isDisabled: boolean }
	| { kind: "retry" }
	| { kind: "skip"; isDisabled: boolean };

export type MusicView = {
	/** Piano can be turned on and off: a piece is here. */
	hasChip: boolean;
	/** The piece heard now, or how many there are. */
	title: string;
	reason: string | null;
	/** Of a running download, in percent. */
	progress: number | null;
	aside: MusicAside | null;
	action: MusicAction | null;
};

const calmPieces = (count: number) => `${count} calm ${count === 1 ? "piece" : "pieces"}`;

const CATALOGUE_NUMBER = /, (?:BWV|Op\.) \d+(?: No\. \d+)?/;

/** Without the catalogue number, so a phone shows the whole name in the line's two rows. */
export const pieceTitle = ({ composer, title }: PianoPiece) =>
	`${composer.split(" ").at(-1)}: ${title.replace(CATALOGUE_NUMBER, "")}`;

export function musicPresence(music: MusicState, isSupported: boolean): MusicPresence {
	if (!isSupported) return null;
	if (music.pieces.length > 0) return "here";
	if (music.run) return "downloading";
	const isUnasked = !music.hasChecked && !music.error && music.availability === "unavailable";
	return isUnasked ? "unknown" : "missing";
}

/** The group stays when the catalog gives nothing: it was shown while it was asked. */
function whyNoMore(music: MusicState, presence: MusicPresence): string | null {
	if (music.error) return MUSIC_ERRORS[music.error];
	if (presence !== "missing" || music.availability !== "unavailable") return null;
	return music.isOffline ? MUSIC_ERRORS["needs-connection"] : "Not available right now";
}

/** The Music group for what is on the device, what a download does and what is heard. */
export function musicView(
	music: MusicState,
	isSupported: boolean,
	playing: PianoPiece | null,
	isPaused = false,
): MusicView | null {
	const presence = musicPresence(music, isSupported);
	if (!presence) return null;
	const { pieces, pieceCount, bytesMissing, run } = music;
	const hasChip = presence === "here";
	const isPartial = pieces.length < pieceCount;
	return {
		hasChip,
		title: hasChip
			? playing
				? pieceTitle(playing)
				: isPartial
					? `${pieces.length} of ${pieceCount} pieces`
					: calmPieces(pieceCount)
			: calmPieces(pieceCount),
		reason: run ? null : whyNoMore(music, presence),
		progress: run ? (run.doneBytes / Math.max(1, run.totalBytes)) * 100 : null,
		aside: run
			? {
					kind: "run",
					amount: run.totalBytes > 0 ? formatBytePair(run.doneBytes, run.totalBytes) : null,
					isCancelling: run.isCancelling,
				}
			: hasChip && isPartial && music.hasChecked
				? bytesMissing > 0
					? { kind: "rest", bytes: bytesMissing }
					: { kind: "retry" }
				: null,
		action: hasChip
			? playing && { kind: "skip", isDisabled: isPaused || pieces.length < 2 }
			: run
				? null
				: music.error
					? { kind: "retry" }
					: {
							kind: "download",
							// Unknown until the catalog answers; a download asks it again.
							bytes: bytesMissing || PIANO_PIECES.reduce((sum, piece) => sum + piece.bytes, 0),
							isDisabled: presence === "unknown",
						},
	};
}
