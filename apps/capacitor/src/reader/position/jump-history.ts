import { createChannel } from "./channel";
import type { KeptWord, PositionController } from "./types";

export type JumpHistory = {
	/** Browsing: shows the spot before (-1) or after (1) a jump; nothing is saved, Read here saves it (§17 I27). */
	stepJump(by: -1 | 1): void;
	/** How many spots `stepJump` can step back and on; none outside browse. */
	jumpSteps(): { earlier: number; later: number };
	onJumpSteps(listener: () => void): () => void;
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
	const clear = () => {
		if (earlier.length + later.length === 0) return;
		earlier = [];
		later = [];
		changes.emit();
	};
	base.onBrowse(clear);
	const canStep = () => base.browseAnchor() !== null && base.playback() === null;
	return {
		...base,
		jump(word, offered, offsetPx) {
			const from = base.kept();
			base.jump(word, offered, offsetPx);
			const to = base.kept();
			if (base.browseAnchor() === null || to === from || to.word === from.word) return;
			earlier.push(from);
			later = [];
			changes.emit();
		},
		stepJump(by) {
			const [source, other] = by < 0 ? [earlier, later] : [later, earlier];
			if (!canStep() || source.length === 0) return;
			const from = base.kept();
			const spot = source.pop() as KeptWord;
			base.jump(spot.word, true);
			other.push(from);
			changes.emit();
		},
		jumpSteps: () =>
			base.browseAnchor() === null
				? { earlier: 0, later: 0 }
				: { earlier: earlier.length, later: later.length },
		onJumpSteps: changes.on,
		async dispose() {
			changes.clear();
			await base.dispose();
		},
	};
}
