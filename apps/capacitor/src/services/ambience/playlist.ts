import type { PianoPiece } from "./pieces";

/** The order of the pieces and the place in it. It knows no audio, so the place outlives a stop. */
export function createPlaylist(random: () => number) {
	let upcoming: PianoPiece[] = [];
	/** Dealt since the last shuffle, the current piece included. */
	const dealt = new Set<PianoPiece>();
	let piece: PianoPiece | null = null;
	let offset = 0;

	/** Shuffles in every piece this round has not had yet. */
	function join(available: readonly PianoPiece[]) {
		for (const candidate of available) {
			if (dealt.has(candidate) || upcoming.includes(candidate)) continue;
			upcoming.splice(Math.floor(random() * (upcoming.length + 1)), 0, candidate);
		}
	}

	function next(available: readonly PianoPiece[]) {
		upcoming = upcoming.filter((candidate) => available.includes(candidate));
		join(available);
		if (upcoming.length === 0) {
			dealt.clear();
			join(available);
			if (upcoming.length > 1 && upcoming[0] === piece) upcoming.push(...upcoming.splice(0, 1));
		}
		piece = upcoming.shift() ?? null;
		if (piece) dealt.add(piece);
		offset = 0;
	}

	return {
		next,
		piece: () => piece,
		/** Where to go on; moves to the next piece when the current one is not available. */
		place(available: readonly PianoPiece[]): { piece: PianoPiece; offset: number } | null {
			if (!piece || !available.includes(piece)) next(available);
			return piece && { piece, offset };
		},
		keepOffset(seconds: number) {
			offset = seconds;
		},
	};
}
