import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "@/components/toast";
import { useReaderInputSettings } from "@/hooks/use-reader-input-settings";
import type { AutoScrollOwner } from "../position/auto-scroll";
import type { PositionController } from "../position/types";

export type AutoScrollStatus = "off" | "running" | "paused";
export type AutoScroll = ReturnType<typeof useAutoScroll>;

/** A frame after a hidden tab or a stall moves at most this far, so nothing jumps. */
const MAX_FRAME_MS = 100;
/** The view stopped moving this long: the book's end. */
const STUCK_MS = 1000;

function lineHeightOf(scroller: HTMLElement): number {
	const style = getComputedStyle(scroller.querySelector("p") ?? scroller);
	return Number.parseFloat(style.lineHeight) || Number.parseFloat(style.fontSize) * 1.5 || 24;
}

/**
 * Scrolls the scroll layout on by itself, `speed` lines a minute. It owns the position while it runs
 * (§17 I26): a touch, a jump or playback takes it over, which pauses it with the word at rest saved.
 */
export function useAutoScroll(
	controller: PositionController | undefined,
	scroller: HTMLElement | null,
	isBlocked: boolean,
) {
	const { autoScrollSpeed: speed, setAutoScrollSpeed } = useReaderInputSettings();
	const [status, setStatus] = useState<AutoScrollStatus>("off");
	const speedRef = useRef(speed);
	speedRef.current = speed;
	const run = useRef<{ owner: AutoScrollOwner; frame: number } | null>(null);

	const halt = useCallback((next: AutoScrollStatus) => {
		const current = run.current;
		run.current = null;
		if (current) {
			cancelAnimationFrame(current.frame);
			current.owner.stop();
		}
		setStatus(next);
	}, []);

	const start = useCallback(() => {
		if (!controller || !scroller || run.current) return;
		const anchor = controller.browseAnchor();
		const owner = controller.autoScroll();
		if (!owner) return;
		// Starting takes the browsed spot as the reading place, which saves it (LESE-416.1, D12).
		if (anchor && controller.word() !== anchor.word)
			toast.info("Reading from here", { id: "auto-scroll-reads-here" });
		const pxPerLine = lineHeightOf(scroller);
		let carry = 0;
		let last = performance.now();
		let stuckSince: number | null = null;
		const step = (now: number) => {
			if (!owner.isCurrent()) return halt("paused");
			carry += (Math.min(now - last, MAX_FRAME_MS) * speedRef.current * pxPerLine) / 60_000;
			last = now;
			const by = Math.floor(carry);
			if (by >= 1) {
				carry -= by;
				const before = scroller.scrollTop;
				scroller.scrollTop = before + by;
				const moved = scroller.scrollTop > before;
				stuckSince = moved ? null : (stuckSince ?? now);
				if (moved) owner.moved();
				else if (now - (stuckSince ?? now) > STUCK_MS) return halt("paused");
			}
			run.current = { owner, frame: requestAnimationFrame(step) };
		};
		run.current = { owner, frame: requestAnimationFrame(step) };
		setStatus("running");
	}, [controller, scroller, halt]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: a new view or session ends a run in the old one
	useEffect(() => () => halt("off"), [halt, controller, scroller]);
	useEffect(() => {
		if (isBlocked) halt("off");
	}, [isBlocked, halt]);

	const canStart = !!controller && !!scroller && !isBlocked;
	return {
		status,
		canStart,
		speed,
		setSpeed: setAutoScrollSpeed,
		start,
		toggle: () => (status === "running" ? halt("paused") : start()),
		close: () => halt("off"),
	};
}
