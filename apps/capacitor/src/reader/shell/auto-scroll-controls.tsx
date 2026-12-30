import { SETTING_CONSTRAINTS } from "@lesefluss/core";
import { Button } from "@lesefluss/ui/button";
import { Stepper } from "@lesefluss/ui/stepper";
import { ChevronsDown, Pause, Play, X } from "lucide-react";
import type { ReaderMenuItem } from "@/pages/reader/more-menu";
import type { AutoScroll } from "./use-auto-scroll";

const { min, max, step } = SETTING_CONSTRAINTS.AUTO_SCROLL_SPEED;

/** The ⋯ item that starts auto-scroll in the scroll layout, or stops it while it runs or waits. */
export function autoScrollItems(autoScroll: AutoScroll, disabled: boolean): ReaderMenuItem[] {
	const isOff = autoScroll.status === "off";
	if (isOff && !autoScroll.canStart) return [];
	const label = isOff ? "Auto-scroll" : "Stop auto-scroll";
	return [
		{ label, icon: ChevronsDown, onSelect: isOff ? autoScroll.start : autoScroll.close, disabled },
	];
}

/** Play, pause, speed and close for auto-scroll, docked above the progress bar as the listen controls are. */
export function AutoScrollControls({ autoScroll }: { autoScroll: AutoScroll }) {
	const { status, speed, setSpeed } = autoScroll;
	if (status === "off") return null;
	const isRunning = status === "running";
	return (
		<div className="absolute inset-x-0 bottom-full h-0">
			<div
				className="read-aloud-controls read-aloud-controls--docked auto-scroll-controls"
				data-testid="auto-scroll-controls"
				data-toast-clear
				onPointerDown={(event) => event.stopPropagation()}
			>
				<div className="auto-scroll-row">
					<button
						type="button"
						className="rsvp-playpause"
						onClick={autoScroll.toggle}
						aria-label={isRunning ? "Pause auto-scroll" : "Resume auto-scroll"}
					>
						{isRunning ? <Pause className="size-6" /> : <Play className="size-6" />}
					</button>
					<Stepper
						label="Auto-scroll speed"
						className="border-0 text-(--reading-text)"
						valueClassName="min-w-[6ch] font-normal"
						canDecrement={speed > min}
						canIncrement={speed < max}
						onDecrement={() => setSpeed(Math.max(min, speed - step))}
						onIncrement={() => setSpeed(Math.min(max, speed + step))}
						value={
							<span className="read-aloud-wpm">
								<span className="rsvp-wpm-value">{speed}</span>
								<span className="rsvp-wpm-label">lines/min</span>
							</span>
						}
					/>
					<Button
						variant="ghost"
						size="icon"
						onClick={autoScroll.close}
						aria-label="Stop auto-scroll"
					>
						<X />
					</Button>
				</div>
			</div>
		</div>
	);
}
