import { type AmbienceMix, ambienceLayers, DEFAULT_AMBIENCE_MIX } from "@lesefluss/core";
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
	/** The browser starts no sound before a tap. */
	isWaitingForTap: boolean;
	/** The mix may sound in this sitting: it started with the book, or by a tap. */
	isStarted: boolean;
	/** Only the settings page plays the mix, so nothing starts without a tap. */
	isPreview: boolean;
	/** A mix synced in under the one playing, which waits for the next sitting or Start. */
	kept: { mix: AmbienceMix; incoming: string } | null;
};

export type AmbienceSettings = { isOn: boolean; mix: AmbienceMix; isAutoStart: boolean };

const IDLE: AmbienceState = {
	statuses: {},
	isVoiceOn: false,
	isSessionPaused: false,
	piano: { piece: null, failed: [] },
	isWaitingForTap: false,
	isStarted: false,
	isPreview: false,
	kept: null,
};

/** What should sound now, from every condition around it. The engine's code loads with the first sound. */
export function createAmbienceController(loadEngine: () => Promise<CreateEngine>) {
	let settings: AmbienceSettings = { isOn: false, mix: DEFAULT_AMBIENCE_MIX, isAutoStart: false };
	let readers = 0;
	let previews = 0;
	let isGentle = false;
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

	const isOpen = () => readers > 0 || grace !== null || previews > 0;

	function plan(): AmbiencePlan {
		const next = ambiencePlan({
			isOn: settings.isOn && state.isStarted,
			mix: settings.mix,
			isOpen: isOpen(),
			blocks: new Set(holds.values()),
		});
		// Leaving a paused book lifts its pause too: the grace may carry a sound on, never start one.
		const isStart = next.mode === "playing" && lastMode !== "playing";
		const mayStart = readers > 0 || previews > 0;
		return { ...next, mode: isStart && !mayStart ? "held" : next.mode, isGentle };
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

	/** Opening or closing a book or the settings page; what a sitting began with ends with the last one. */
	function updateHolders() {
		const isPreview = previews > 0 && readers === 0 && grace === null;
		const isOver = !isOpen() || (isPreview && !state.isPreview && isGentle);
		if (isOver) publish({ isPreview, isStarted: false, kept: null });
		else if (isPreview !== state.isPreview) publish({ isPreview });
		update();
	}

	function update() {
		const { isOn, isAutoStart, mix } = settings;
		const startsWithBook = isOn && isAutoStart && ambienceLayers(mix).length > 0;
		if (!state.isStarted && readers > 0 && startsWithBook) {
			isGentle = true;
			publish({ isStarted: true });
		}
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
				engine = create((statuses, piano, isWaitingForTap = false) =>
					publish({ statuses, piano, isWaitingForTap }),
				);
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
		set(next: AmbienceSettings) {
			settings = next;
			update();
		},
		/** A tap started or changed the mix: it sounds in this sitting, as stored. A toast's Undo can
		 *  come after the last one closed; the next one must not begin with it. */
		start() {
			if (!isOpen()) return;
			isGentle = false;
			publish({ isStarted: true, kept: null });
			update();
		},
		/** The sitting is as before a start: silent until a tap or the next book. */
		stop() {
			publish({ isStarted: false, kept: null });
			update();
		},
		/** Keeps the mix that plays now while `incoming`, from another device, is stored under it. */
		keepPlaying(incoming: string) {
			const isPlaying = settings.isOn && state.isStarted && isOpen();
			if (isPlaying && ambienceLayers(settings.mix).length > 0)
				publish({ kept: { mix: settings.mix, incoming } });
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
			updateHolders();
			return () => {
				readers--;
				if (readers > 0) return;
				grace = setTimeout(() => {
					grace = null;
					updateHolders();
				}, READER_GRACE_MS);
			};
		},
		/** The settings page plays the mix like a reader, but only from a tap and never past its close. */
		holdPreview(): () => void {
			previews++;
			updateHolders();
			return () => {
				previews--;
				updateHolders();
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
