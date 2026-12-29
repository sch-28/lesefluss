import {
	type AmbienceLayerId,
	type AmbienceMix,
	ambienceLayers,
	serializeAmbienceMix,
	withAmbienceLayer,
} from "@lesefluss/core";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useAutoSaveSettings } from "@/hooks/use-auto-save-settings";
import { ambience } from "@/services/ambience/ambience";
import type { LayerStatus, LayerStatuses } from "@/services/ambience/engine";
import {
	hasAwaitedPiece,
	isAwaitingPiece,
	stopAwaitingPiece,
	subscribeMusic,
} from "@/services/ambience/music";
import { countsToCap, isMusic, isNoise, MAX_RECORDED_LAYERS } from "@/services/ambience/plan";
import { useAmbienceState, useSavedAmbience } from "@/services/ambience/use-ambience";
import { useStartStop } from "./use-start-stop";

const NEW_LAYER_VOLUME = 0.5;

export type LoadError = Extract<LayerStatus, "needs-connection" | "failed">;
type LoadErrors = Partial<Record<AmbienceLayerId, LoadError>>;

const isError = (status: LayerStatus | undefined): status is LoadError =>
	status === "needs-connection" || status === "failed";

/** The mixer's state: the saved mix, or the one under a dragged slider until it is let go. */
export function useAmbienceMix() {
	const { replaceAll, isPending } = useAutoSaveSettings();
	const { start, stop } = useStartStop();
	const { isOn, isRunning, isAutoStart, startsWithBook, mix: saved } = useSavedAmbience();
	const { statuses, isVoiceOn, isSessionPaused, isWaitingForTap, isPreview, piano } =
		useAmbienceState();
	const now = useRef({ isOn, isRunning });
	now.current = { isOn, isRunning };
	const [draft, setDraft] = useState<AmbienceMix | null>(null);
	const [refused, setRefused] = useState<LoadErrors>({});
	const [isAskedForSound, setAskedForSound] = useState(false);
	const [tapped, setTapped] = useState<AmbienceLayerId[]>([]);
	const written = useRef<string | null>(null);
	// biome-ignore lint/correctness/useExhaustiveDependencies: any new saved mix replaces the one written here
	useEffect(() => {
		written.current = null;
	}, [saved]);
	const justAdded = useRef(new Set<AmbienceLayerId>());
	const mix = draft ?? saved;
	const layers = ambienceLayers(mix);
	const recordedCount = layers.filter(({ id }) => countsToCap(id)).length;
	const isFull = recordedCount >= MAX_RECORDED_LAYERS;

	const write = (next: AmbienceMix, ambienceOn: boolean) => {
		setDraft(null);
		setAskedForSound(false);
		written.current = serializeAmbienceMix(next);
		// One write: the refetch after a first one could bring the old on/off state back.
		replaceAll({ ambienceMix: written.current, ambienceOn }).catch(() => {});
	};
	const save = (next: AmbienceMix, { isStarting = false } = {}) => {
		// Emptied, it stops: a mix synced later must not start on its own.
		const isEmpty = ambienceLayers(next).length === 0;
		const isPlaying = !isEmpty && (isStarting || isRunning);
		write(next, isPlaying || (isOn && !isEmpty));
		if (isPlaying) ambience.start();
		if (isEmpty) ambience.stop();
	};
	const preview = (next: AmbienceMix) => {
		// The slider reports a key step's change after its commit: a draft then would never end.
		const isStored =
			serializeAmbienceMix(next) === (written.current ?? serializeAmbienceMix(saved));
		setDraft(isStored ? null : next);
		ambience.preview(next);
	};

	/** A drag that ends without a release (its sheet closed) saves nothing, so what plays goes back too. */
	const dropPreview = () => {
		if (!draft) return;
		setDraft(null);
		ambience.preview(saved);
	};
	const dropPreviewRef = useRef(dropPreview);
	dropPreviewRef.current = dropPreview;
	useEffect(() => () => dropPreviewRef.current(), []);

	const settle = (current: LayerStatuses) => {
		const failed: LoadErrors = {};
		let next = saved;
		for (const id of justAdded.current) {
			const status = current[id];
			if (status === "playing") justAdded.current.delete(id);
			if (!isError(status)) continue;
			justAdded.current.delete(id);
			failed[id] = status;
			next = withAmbienceLayer(next, id, null);
		}
		if (next === saved) return;
		setRefused((before) => ({ ...before, ...failed }));
		save(next);
	};
	const settleRef = useRef(settle);
	settleRef.current = settle;
	useEffect(() => settleRef.current(statuses), [statuses]);

	// A piece asked for on a page left since must not start sound on this one untapped.
	const isWaitFromBefore = useRef(isAwaitingPiece());
	const isAwaiting = useSyncExternalStore(subscribeMusic, isAwaitingPiece);
	useEffect(() => {
		if (!isAwaiting) isWaitFromBefore.current = false;
	}, [isAwaiting]);

	/** A mix that was stopped stays so. */
	const addPiano = () => {
		if (!hasAwaitedPiece()) return;
		const isStarting = layers.length === 0 && !isWaitFromBefore.current;
		stopAwaitingPiece();
		if (mix.layers.piano !== undefined) return;
		save(withAmbienceLayer(mix, "piano", NEW_LAYER_VOLUME), { isStarting });
	};
	const addPianoRef = useRef(addPiano);
	addPianoRef.current = addPiano;
	const isPianoArriving = useSyncExternalStore(subscribeMusic, hasAwaitedPiece) && !isPending;
	useEffect(() => {
		if (isPianoArriving) addPianoRef.current();
	}, [isPianoArriving]);

	return {
		isRunning,
		start() {
			if (layers.length === 0) return setAskedForSound(true);
			start();
		},
		stop,
		/** Silent here, and the next book starts it. */
		startsWithBook,
		isAutoStart,
		/** Heard on the settings page only while that is open. */
		isPreview,
		isWaitingForTap,
		statuses,
		retry: ambience.retry,
		/** Start was tapped with nothing in the mix. */
		isAskedForSound: isAskedForSound && layers.length === 0,
		mix,
		layers,
		recordedCount: Math.min(recordedCount, MAX_RECORDED_LAYERS),
		hasNoise: layers.some(({ id }) => isNoise(id)),
		hasMusic: layers.some(({ id }) => isMusic(id)),
		isFull,
		isVoiceOn,
		isSessionPaused,
		/** The piano piece heard now; null under read-aloud, at volume 0, before the browser's first tap and while it loads. */
		playingPiece:
			isRunning && !isVoiceOn && !isWaitingForTap && mix.master > 0 && statuses.piano === "playing"
				? piano.piece
				: null,
		/** The sounds tapped so far, last first. */
		tapped,
		isLoading: (id: AmbienceLayerId) => statuses[id] === "loading",
		/** Why a sound is silent: a stored one keeps its place in the mix, one just tapped is out of it again. */
		errorOf(id: AmbienceLayerId): LoadError | null {
			const status = statuses[id];
			if (isError(status)) return status;
			// With the mix full, that is the reason a recording cannot be tapped.
			return isFull && countsToCap(id) ? null : (refused[id] ?? null);
		},
		dropPreview,
		dropRequest: () => setAskedForSound(false),
		previewMaster: (master: number) => preview({ ...mix, master }),
		saveMaster: (master: number) => save({ ...mix, master }),
		previewLayer: (id: AmbienceLayerId, volume: number) =>
			preview(withAmbienceLayer(mix, id, volume)),
		saveLayer: (id: AmbienceLayerId, volume: number) => save(withAmbienceLayer(mix, id, volume)),
		toggleLayer(id: AmbienceLayerId) {
			if (isMusic(id)) stopAwaitingPiece();
			setRefused(({ [id]: _, ...rest }) => rest);
			setTapped((before) => [id, ...before.filter((other) => other !== id)]);
			if (mix.layers[id] !== undefined) {
				justAdded.current.delete(id);
				return save(withAmbienceLayer(mix, id, null));
			}
			// A piano tapped has its pieces; no failure takes it out again.
			if (!isMusic(id)) justAdded.current.add(id);
			save(withAmbienceLayer(mix, id, NEW_LAYER_VOLUME), { isStarting: true });
		},
		/** Returns its undo, which brings the replaced mix back as it was, playing or not. */
		applyMix(next: AmbienceMix): () => void {
			justAdded.current.clear();
			setRefused({});
			save(next, { isStarting: true });
			return () => {
				justAdded.current.clear();
				setRefused({});
				write(mix, isRunning ? now.current.isOn : isOn);
				if (!isRunning) ambience.stop();
				else if (now.current.isRunning) ambience.start();
			};
		},
	};
}

export type AmbienceMixer = ReturnType<typeof useAmbienceMix>;
