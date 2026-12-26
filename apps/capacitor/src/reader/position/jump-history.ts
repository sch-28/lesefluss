import { createChannel } from "./channel";
import type { KeptWord, PositionController } from "./types";

export type JumpHistory = {
	/** Browsing: shows the spot before (-1) or after (1) a jump; nothing is saved, Read here saves it (§17 I27). */
	stepJump(by: -1 | 1): void;
	/** How many spots `stepJump` can step back and on; none outside browse. */
	jumpSteps(): { earlier: number; later: number };
	onJumpSteps(listener: () => void): () => void;
	/** Runs `move` with its jumps left out of the steps: a search hit's ▲/▼ has its own bar (LESE-416.1, D3). */
	unrecorded(move: () => void): void;
};

type Base = Omit<PositionController, keyof JumpHistory>;

/**
 * The spots a browse jumped from, to step back and on through. A jump records where the view was;
 * a step shows a recorded spot as a jump does, so the saved place stays the browse anchor.
 */
export function withJumpHistory(base: Base): PositionController {
	let earlier: KeptWord[] = [];
	let later: KeptWord[] = [];
	const changes = createChannel<[]>();
	base.onBrowse(() => {
		if (earlier.length + later.length === 0) return;
		earlier = [];
		later = [];
		changes.emit();
	});
	const canStep = () => base.browseAnchor() !== null && base.playback() === null;
	let isRecording = true;
	const none = { earlier: 0, later: 0 };
	return {
		...base,
		jump(word, offered, offsetPx) {
			const from = base.kept();
			base.jump(word, offered, offsetPx);
			if (!isRecording || !base.browseAnchor() || base.kept().word === from.word) return;
			earlier.push(from);
			later = [];
			changes.emit();
		},
		stepJump(by) {
			const [source, other] = by < 0 ? [earlier, later] : [later, earlier];
			if (!canStep() || source.length === 0) return;
			const from = base.kept();
			base.jump((source.pop() as KeptWord).word, true);
			other.push(from);
			changes.emit();
		},
		jumpSteps: () =>
			base.browseAnchor() ? { earlier: earlier.length, later: later.length } : none,
		onJumpSteps: changes.on,
		unrecorded(move) {
			isRecording = false;
			try {
				move();
			} finally {
				isRecording = true;
			}
		},
		async dispose() {
			changes.clear();
			await base.dispose();
		},
	};
}
