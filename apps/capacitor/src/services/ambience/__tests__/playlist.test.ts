import { describe, expect, it } from "vitest";
import type { PianoPiece } from "../pieces";
import { createPlaylist } from "../playlist";

const piecesOf = (count: number) =>
	Array.from({ length: count }, (_, i) => ({ id: `p${i}` }) as PianoPiece);
/** Repeatable, and different enough from call to call. */
function seeded(seed: number) {
	let state = seed;
	return () => {
		state = (state * 16807) % 2147483647;
		return state / 2147483647;
	};
}

describe("piano playlist (LESE-435.4)", () => {
	it("deals every piece once per round, and none back to back over a reshuffle", () => {
		const orders = new Set<string>();
		for (let seed = 1; seed <= 200; seed++) {
			const pieces = piecesOf(4);
			const list = createPlaylist(seeded(seed));
			const dealt = Array.from({ length: 12 }, () => {
				list.next(pieces);
				return list.piece()?.id;
			});
			for (const from of [0, 4, 8]) expect(new Set(dealt.slice(from, from + 4)).size).toBe(4);
			for (let i = 1; i < dealt.length; i++) expect(dealt[i]).not.toBe(dealt[i - 1]);
			orders.add(dealt.slice(0, 4).join());
		}
		expect(orders.size).toBe(24);
	});

	it("repeats the only piece there is", () => {
		const [only] = piecesOf(1);
		const list = createPlaylist(seeded(1));
		list.next([only]);
		list.next([only]);
		expect(list.piece()).toBe(only);
	});

	it("plays a new piece in the round it arrives in", () => {
		const [a, b, late] = piecesOf(3);
		const list = createPlaylist(seeded(1));
		list.next([a, b]);
		const first = list.piece();
		list.next([a, b, late]);
		const second = list.piece();
		list.next([a, b, late]);
		expect(new Set([first, second, list.piece()]).size).toBe(3);
	});

	it("keeps its place while the piece is there, and moves on when it is gone", () => {
		const [a, b] = piecesOf(2);
		const list = createPlaylist(seeded(1));
		const start = list.place([a, b]);
		list.keepOffset(12);
		expect(list.place([a, b])).toEqual({ piece: start?.piece, offset: 12 });
		const other = start?.piece === a ? b : a;
		expect(list.place([other])).toEqual({ piece: other, offset: 0 });
		expect(list.place([])).toBeNull();
	});
});
