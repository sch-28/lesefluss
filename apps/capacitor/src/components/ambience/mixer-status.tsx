import { getMusicState, isMusicSupported } from "@/services/ambience/music";
import { audibleLayers, type LayerTarget } from "@/services/ambience/plan";
import { musicPresence } from "./music-view";
import type { AmbienceMixer } from "./use-ambience-mix";

type Playback = Pick<
	AmbienceMixer,
	| "isRunning"
	| "isPreview"
	| "isAutoStart"
	| "startsWithBook"
	| "mix"
	| "statuses"
	| "isVoiceOn"
	| "isSessionPaused"
	| "isWaitingForTap"
>;
type StatusLine = { text: string; canRetry?: boolean };

function silentLoad(mixer: Playback, heard: LayerTarget[]): StatusLine | null {
	const states = heard.map(({ id }) => mixer.statuses[id]);
	const isAnyHeard = states.some((s) => s === "playing" || s === "loading" || s === undefined);
	if (isAnyHeard) return states.includes("playing") ? null : { text: "Loading" };
	if (states.includes("needs-connection"))
		return { text: "Silent: needs a connection", canRetry: true };
	if (states.includes("failed")) return { text: "Silent: couldn't load", canRetry: true };
	const isPianoHere = musicPresence(getMusicState(), isMusicSupported()) !== null;
	return {
		text: isPianoHere ? "Silent until a piece is downloaded" : "Silent: piano isn't available here",
	};
}

/** What the mix does now, and why it is silent while it is started. */
export function statusLine(mixer: Playback): StatusLine {
	const { isRunning, isPreview, mix } = mixer;
	if (mixer.startsWithBook) return { text: "Starts with your next book" };
	if (!isRunning) return { text: "Stopped" };
	if (mixer.isVoiceOn) return { text: "Silent until you close Listen" };
	if (mixer.isSessionPaused) return { text: "Silent while reading is paused" };
	if (mix.master === 0) return { text: "Silent: the volume is at 0" };
	const audible = audibleLayers(mix);
	if (audible.length === 0) return { text: "Silent: every sound is at 0" };
	if (mixer.isWaitingForTap) return { text: "Silent until you tap anywhere" };
	const load = silentLoad(mixer, audible);
	if (load) return load;
	if (!isPreview) return { text: "Playing" };
	const { isAutoStart } = mixer;
	return {
		text: isAutoStart
			? "Playing here, then with your next book"
			: "Playing until you leave this page",
	};
}

/** One line of the same height, so nothing moves when its words change; at large text the words wrap instead. */
export function MixerStatus({ mixer }: { mixer: AmbienceMixer }) {
	const { text, canRetry } = statusLine(mixer);
	return (
		<div className="@container flex min-h-5 min-w-[min(100%,8rem)] flex-1 items-center gap-2 text-muted-foreground text-xs">
			<p
				data-mixer-status
				role="status"
				title={text}
				className="wrap-anywhere m-0 min-w-0 @min-[10rem]:truncate"
			>
				{text}
			</p>
			{canRetry && (
				<button
					type="button"
					className="relative shrink-0 rounded-sm font-medium text-primary before:absolute before:-inset-x-2 before:-top-7 before:bottom-0 before:content-[''] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
					onClick={mixer.retry}
				>
					Try again
				</button>
			)}
		</div>
	);
}
