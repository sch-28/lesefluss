import type { AmbienceLayerId } from "@lesefluss/core";
import type { CreateEngine, LayerStatus } from "../services/ambience/engine";
import type { PianoState } from "../services/ambience/piano";
import type { PianoPiece } from "../services/ambience/pieces";
import type { AmbiencePlan } from "../services/ambience/plan";

/**
 * Dev-only stand-in for the ambience engine: a browser test reads what would sound, and sets how a
 * sound loads, through `window.__lesefluss_e2e_ambience`. Enabled by setting
 * `window.__lesefluss_e2e_fakeAmbience` before the app loads; the callsite is behind `import.meta.env.DEV`.
 */

export type E2EAmbienceDriver = {
	plan: () => AmbiencePlan | null;
	/** What each sound reports from now on; a sound not named here plays at once. */
	setStatuses: (statuses: Partial<Record<AmbienceLayerId, LayerStatus>>) => void;
	/** The piano piece reported from now on, and the ones that did not play. */
	setPiano: (state: Partial<PianoState>) => void;
	/** Whether the browser holds the sound back until a tap. */
	setWaitingForTap: (isWaiting: boolean) => void;
	/** How often Skip was asked for. */
	skips: () => number;
};

type FakeWindow = {
	__lesefluss_e2e_fakeAmbience?: boolean;
	__lesefluss_e2e_ambience?: E2EAmbienceDriver;
	__lesefluss_e2e_pieces?: PianoPiece[];
};
const fakeWindow = () => window as unknown as FakeWindow;

/** The piano pieces a browser test sets before the app loads, in place of the manifest's. */
export const testPieces = (): PianoPiece[] | null =>
	(typeof window !== "undefined" && fakeWindow().__lesefluss_e2e_pieces) || null;

export const isFakeAmbienceRequested = () => fakeWindow().__lesefluss_e2e_fakeAmbience === true;

export const createFakeAmbienceEngine: CreateEngine = (onStatus) => {
	let plan: AmbiencePlan | null = null;
	let forced: Partial<Record<AmbienceLayerId, LayerStatus>> = {};
	let piano: PianoState = { piece: null, failed: [] };
	let skips = 0;
	let isWaitingForTap = false;
	const report = () => {
		const layers = plan?.mode === "released" ? [] : (plan?.layers ?? []);
		onStatus(
			Object.fromEntries(layers.map(({ id }) => [id, forced[id] ?? "playing"])),
			piano,
			isWaitingForTap && plan?.mode === "playing",
		);
	};
	fakeWindow().__lesefluss_e2e_ambience = {
		plan: () => plan,
		setStatuses: (statuses) => {
			forced = statuses;
			report();
		},
		setPiano: (state) => {
			piano = { ...piano, ...state };
			report();
		},
		setWaitingForTap: (isWaiting) => {
			isWaitingForTap = isWaiting;
			report();
		},
		skips: () => skips,
	};
	return {
		apply: (next) => {
			plan = next;
			report();
		},
		retry: report,
		skip: () => void skips++,
	};
};
