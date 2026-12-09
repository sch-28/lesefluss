import type { Command } from "@/commands/registry";

export type SessionPause = { paused: boolean; toggle: () => void };

/** P in every reader, as the two-finger tap: pauses the sitting, or resumes it, while no sheet or popover holds the keys. */
export function sessionPauseCommand(pause: SessionPause, isFree: () => boolean): Command {
	return {
		id: "reader.pause",
		title: pause.paused ? "Resume reading" : "Pause reading",
		sheetTitle: "Pause or resume reading",
		keywords: ["break", "session", "stop"],
		scope: "reader",
		keys: ["p"],
		when: isFree,
		run: pause.toggle,
	};
}
