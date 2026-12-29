import { type AmbienceMix, DEFAULT_AMBIENCE_MIX } from "@lesefluss/core";
import { log } from "@/utils/log";
import type { AmbienceEngine, CreateEngine, LayerStatus, LayerStatuses } from "./engine";
import type { PianoState } from "./piano";
import { type AmbienceBlock, type AmbiencePlan, ambiencePlan } from "./plan";

/** Outlasts a chapter change or a route remount, as the reader's own session grace does. */
export const READER_GRACE_MS = 2000;

export type AmbienceState = {
	statuses: LayerStatuses;
	/** Read-aloud is on, so the mix keeps silent. */
	isVoiceOn: boolean;
	/** The sitting is paused, and the mix with it. */
	isSessionPaused: boolean;
	piano: PianoState;
};

const IDLE: AmbienceState = {
	statuses: {},
	isVoiceOn: false,
	isSessionPaused: false,
	piano: { piece: null, failed: [] },
};

/** What should sound now, from every condition around it. The engine's code loads with the first sound. */
export function createAmbienceController(loadEngine: () => Promise<CreateEngine>) {
	let settings: { isOn: boolean; mix: AmbienceMix } = { isOn: false, mix: DEFAULT_AMBIENCE_MIX };
	let readers = 0;
	let grace: ReturnType<typeof setTimeout> | null = null;
	const holds = new Map<symbol, AmbienceBlock>();
	let engine: AmbienceEngine | null = null;
	let loading: Promise<void> | null = null;
	let state = IDLE;
	let lastMode: AmbiencePlan["mode"] = "released";
	const listeners = new Set<() => void>();

	function publish(next: Partial<AmbienceState>) {
		state = { ...state, ...next };
		for (const listener of listeners) listener();
	}

	function plan(): AmbiencePlan {
		const next = ambiencePlan({
			...settings,
			isReaderOpen: readers > 0 || grace !== null,
			blocks: new Set(holds.values()),
		});
		// Leaving a paused book lifts its pause too: the grace may carry a sound on, never start one.
		const isStart = next.mode === "playing" && lastMode !== "playing";
		return isStart && readers === 0 ? { ...next, mode: "held" } : next;
	}

	/** The reader must stay up whatever the audio does. */
	function run(use: (engine: AmbienceEngine) => void) {
		if (!engine) return;
		try {
			use(engine);
		} catch (err) {
			log.warn("ambience", "audio unavailable:", err);
			publishAll("failed");
		}
	}

	/** The wanted layers' status while no engine reports one. */
	function publishAll(status: LayerStatus) {
		const { mode, layers } = plan();
		const wanted = mode === "playing" ? layers : [];
		publish({ statuses: Object.fromEntries(wanted.map(({ id }) => [id, status])) });
	}

	function update() {
		const next = plan();
		lastMode = next.mode;
		if (engine) return run((e) => e.apply(next));
		if (loading) return;
		if (next.mode !== "playing") {
			if (Object.keys(state.statuses).length > 0) publish({ statuses: {} });
			return;
		}
		publishAll("loading");
		loading = loadEngine()
			.then((create) => {
				engine = create((statuses, piano) => publish({ statuses, piano }));
				// The engine reports only what it plays, so a sound turned off meanwhile would keep loading.
				if (plan().mode !== "playing") publish({ statuses: {} });
				run((e) => e.apply(plan()));
			})
			.catch((err) => {
				log.warn("ambience", "engine did not load:", err);
				publishAll("needs-connection");
			})
			.finally(() => {
				loading = null;
			});
	}

	return {
		set(next: { isOn: boolean; mix: AmbienceMix }) {
			settings = next;
			update();
		},
		/** The mix as a slider is dragged, before it is saved. */
		preview(mix: AmbienceMix) {
			settings = { ...settings, mix };
			update();
		},
		/** An open reader. The returned release keeps the sound for the grace, so a remount carries on. */
		holdReader(): () => void {
			readers++;
			if (grace !== null) clearTimeout(grace);
			grace = null;
			update();
			return () => {
				readers--;
				if (readers > 0) return;
				grace = setTimeout(() => {
					grace = null;
					update();
				}, READER_GRACE_MS);
			};
		},
		block(reason: AmbienceBlock): () => void {
			const hold = Symbol(reason);
			const changed = () => {
				const reasons = new Set(holds.values());
				const isVoiceOn = reasons.has("voice");
				const isSessionPaused = reasons.has("session-paused");
				if (isVoiceOn !== state.isVoiceOn || isSessionPaused !== state.isSessionPaused)
					publish({ isVoiceOn, isSessionPaused });
				update();
			};
			holds.set(hold, reason);
			changed();
			return () => {
				if (holds.delete(hold)) changed();
			};
		},
		retry() {
			if (!engine) return update();
			// Applied first: an engine whose audio never opened has nothing to retry.
			run((e) => {
				e.apply(plan());
				e.retry();
			});
		},
		/** On to the next piano piece. */
		skip: () => run((e) => e.skip()),
		subscribe(listener: () => void) {
			listeners.add(listener);
			return () => void listeners.delete(listener);
		},
		state: () => state,
	};
}

export type AmbienceController = ReturnType<typeof createAmbienceController>;
