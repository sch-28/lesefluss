import { BusyLabel } from "@lesefluss/ui/busy-label";
import { Button } from "@lesefluss/ui/button";
import { Play, Square } from "lucide-react";
import type { AmbienceMixer } from "./use-ambience-mix";

/** Starts or stops ambient sound: its name is what a tap does, its description what is so now. */
export function StartStopButton({ mixer }: { mixer: AmbienceMixer }) {
	const { isRunning } = mixer;
	const label = isRunning ? "Stop ambient sound" : "Start ambient sound";
	return (
		<Button
			size="sm"
			variant={isRunning ? "outline" : "default"}
			aria-label={label}
			aria-description={isRunning ? "Started" : "Stopped"}
			onClick={isRunning ? mixer.stop : mixer.start}
		>
			{isRunning ? <Square className="fill-current" /> : <Play className="fill-current" />}
			<BusyLabel isBusy={isRunning} label="Start" busyLabel="Stop" />
		</Button>
	);
}
