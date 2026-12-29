import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MusicState } from "@/services/ambience/music";
import type { PianoPiece } from "@/services/ambience/pieces";

const MB = 1024 * 1024;
const all = vi.hoisted(() =>
	["Johann Sebastian Bach", "Erik Satie", "Claude Debussy"].map((composer, i) => ({
		id: `p${i}`,
		composer,
		title: `Title ${i}`,
		bytes: 5 * 1024 * 1024,
	})),
) as unknown as PianoPiece[];
vi.mock("@/services/ambience/pieces", () => ({ PIANO_PIECES: all }));
vi.mock("@/services/ambience/music", () => ({
	MUSIC_ERRORS: {
		"needs-connection": "Needs a connection",
		unavailable: "Not available right now",
		"not-enough-space": "Not enough space",
		failed: "Couldn't download",
	},
}));
const { musicPresence, musicView, pieceTitle } = await import("../music-view");

let state: MusicState;
const have = (count: number): Partial<MusicState> => ({
	availability: count === 0 ? "not-downloaded" : count < 3 ? "partly" : "downloaded",
	pieces: all.slice(0, count),
	bytesPresent: count * 5 * MB,
	bytesMissing: (3 - count) * 5 * MB,
});
const view = (next: Partial<MusicState>, playing: PianoPiece | null = null, isPaused = false) =>
	musicView({ ...state, ...next }, true, playing, isPaused);
const run = { doneBytes: 6 * MB, totalBytes: 15 * MB, isCancelling: false };

beforeEach(() => {
	state = {
		availability: "not-downloaded",
		isChecking: false,
		hasChecked: true,
		pieces: [],
		pieceCount: 3,
		bytesPresent: 0,
		bytesMissing: 15 * MB,
		run: null,
		error: null,
		isOffline: false,
		isAwaited: false,
	};
});

describe("the Music group", () => {
	it("offers the download with its size", () => {
		expect(view({})).toEqual({
			hasChip: false,
			title: "3 calm pieces",
			reason: null,
			progress: null,
			aside: null,
			action: { kind: "download", bytes: 15 * MB, isDisabled: false },
		});
	});

	it("says why nothing came and offers another try, also without the catalog", () => {
		const failed = { error: "needs-connection", availability: "unavailable", bytesMissing: 0 };
		expect(view(failed as Partial<MusicState>)).toMatchObject({
			hasChip: false,
			reason: "Needs a connection",
			aside: null,
			action: { kind: "retry" },
		});
	});

	it("shows the progress without a chip until a piece is here", () => {
		expect(view({ run })).toMatchObject({
			hasChip: false,
			progress: 40,
			aside: { kind: "run", amount: "6 of 15 MB", isCancelling: false },
			action: null,
		});
		expect(view({ ...have(1), run })).toMatchObject({
			hasChip: true,
			title: "1 of 3 pieces",
			progress: 40,
			aside: { kind: "run" },
			action: null,
		});
	});

	it("names no amount before the size is known", () => {
		expect(view({ run: { ...run, doneBytes: 0, totalBytes: 0 } })).toMatchObject({
			progress: 0,
			aside: { amount: null },
		});
	});

	it("offers the rest with its size, or another try when the size is not known", () => {
		expect(view(have(2))).toMatchObject({
			title: "2 of 3 pieces",
			aside: { kind: "rest", bytes: 5 * MB },
			action: null,
		});
		const offline = { ...have(2), bytesMissing: 0, availability: "unavailable" as const };
		expect(view({ ...offline, error: "failed" })).toMatchObject({
			reason: "Couldn't download",
			aside: { kind: "retry" },
		});
		expect(view({ ...offline, hasChecked: false })?.aside).toBeNull();
	});

	it("names the piece that plays and offers the next one", () => {
		expect(view(have(3))).toMatchObject({ title: "3 calm pieces", aside: null, action: null });
		expect(view(have(3), all[1])).toMatchObject({
			title: "Satie: Title 1",
			action: { kind: "skip", isDisabled: false },
		});
		expect(view(have(1), all[0])?.action).toEqual({ kind: "skip", isDisabled: true });
		expect(view(have(3), all[1], true)).toMatchObject({
			title: "Satie: Title 1",
			action: { kind: "skip", isDisabled: true },
		});
	});

	it("stays while pieces are here and the catalog does not answer", () => {
		expect(view({ ...have(3), availability: "unavailable" })?.hasChip).toBe(true);
	});

	it("holds its place while the catalog is asked and keeps it when nothing comes", () => {
		const none = { availability: "unavailable", bytesMissing: 0 } as const;
		const download = { kind: "download", bytes: 15 * MB };
		expect(view({ ...none, hasChecked: false })).toMatchObject({
			reason: null,
			action: { ...download, isDisabled: true },
		});
		expect(view({ ...none, isOffline: true })).toMatchObject({
			reason: "Needs a connection",
			action: { ...download, isDisabled: false },
		});
		expect(view(none)).toMatchObject({
			reason: "Not available right now",
			action: { ...download, isDisabled: false },
		});
	});

	it("is hidden only where the device cannot play it", () => {
		expect(musicView(state, false, null)).toBeNull();
	});

	it("tells the rest of the mixer what is on the device", () => {
		const presence = (next: Partial<MusicState>, isSupported = true) =>
			musicPresence({ ...state, ...next }, isSupported);
		expect(presence({})).toBe("missing");
		expect(presence({ run })).toBe("downloading");
		expect(presence({ ...have(1), run })).toBe("here");
		expect(presence(have(3), false)).toBeNull();
		expect(presence({ availability: "unavailable" })).toBe("missing");
		expect(presence({ availability: "unavailable", hasChecked: false })).toBe("unknown");
	});
});

it("names a piece without its catalogue number", () => {
	const names = [
		["Prelude in C major, BWV 846", "Prelude in C major"],
		["Goldberg Variations, BWV 988: Aria", "Goldberg Variations: Aria"],
		["Moonlight Sonata, Op. 27 No. 2: I. Adagio", "Moonlight Sonata: I. Adagio"],
		["Gymnopédie No. 1", "Gymnopédie No. 1"],
	];
	for (const [title, shown] of names) {
		expect(pieceTitle({ ...all[0], title })).toBe(`Bach: ${shown}`);
	}
});
