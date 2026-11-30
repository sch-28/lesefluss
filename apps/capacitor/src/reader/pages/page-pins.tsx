import type { PageRotation } from "@lesefluss/core";
import { MessageSquare } from "lucide-react";
import type { RefObject } from "react";
import type { LinkLayer } from "./page-links";
import { rotatedRect } from "./rotated-renderer";
import { dropClickAfterTap, tapLinkAt } from "./tap-link";

/** A spot on a page as the file draws it, unturned: x and y are fractions of its width and height. */
export type PinSpot = { page: number; x: number; y: number };

export type PagePin = PinSpot & { id: string; count: number; label: string };

export type PinLayerInput = {
	pins: readonly PagePin[];
	onOpen: (id: string) => void;
	/** Set while the reader picks a spot: the next tap on a page lands there instead of turning it. */
	onPlace: ((spot: PinSpot) => void) | null;
	rotation: PageRotation;
	/** A strip hears of every page on screen, not only the one at its top; an empty list once it is gone. */
	onShownPages?: (pages: readonly number[]) => void;
};

const PIN_SELECTOR = "[data-page-pin]";
const SURFACE_SELECTOR = "[data-pin-surface]";

const turned = (x: number, y: number, rotation: PageRotation) => {
	const rect = rotatedRect({ x, y, width: 0, height: 0 }, rotation);
	return { x: rect.x, y: rect.y };
};

/** Pins are kept on the unturned page, so a member who turned her copy sees them on the same spot. */
export function shownSpot(spot: { x: number; y: number }, rotation: PageRotation) {
	return turned(spot.x, spot.y, rotation);
}

export function keptSpot(shown: { x: number; y: number }, rotation: PageRotation) {
	return turned(shown.x, shown.y, ((360 - rotation) % 360) as PageRotation);
}

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

/** The spot under a tap at `at` (client px) on one of the pages inside `host`, or null off every page. */
export function spotAt(
	host: HTMLElement | null,
	at: { x: number; y: number },
	rotation: PageRotation,
): PinSpot | null {
	if (!host) return null;
	for (const surface of host.querySelectorAll<HTMLElement>(SURFACE_SELECTOR)) {
		const box = surface.getBoundingClientRect();
		if (box.width <= 0 || box.height <= 0) continue;
		if (at.x < box.left || at.x > box.right || at.y < box.top || at.y > box.bottom) continue;
		const shown = {
			x: clamp01((at.x - box.left) / box.width),
			y: clamp01((at.y - box.top) / box.height),
		};
		return { page: Number(surface.dataset.pinSurface), ...keptSpot(shown, rotation) };
	}
	return null;
}

/** The pointed corner sits on the spot; the pin grows into the page's larger half, so no edge clips it. */
function pinCornerClass(at: { x: number; y: number }): string {
	const growsUp = at.y >= 0.5;
	const growsLeft = at.x > 0.5;
	const corner = growsUp
		? growsLeft
			? "rounded-br-sm"
			: "rounded-bl-sm"
		: growsLeft
			? "rounded-tr-sm"
			: "rounded-tl-sm";
	return `${growsUp ? "-translate-y-full" : ""} ${growsLeft ? "-translate-x-full" : ""} ${corner}`;
}

/**
 * Comment pins over a view's pages inside `host`, as buttons that take no
 * pointer: a tap reaches them through the view's own tap handling, as a link
 * does, so swipes, zoom and pan stay the view's. While placing, every tap is
 * the layer's, on a page or off one, so none turns the page.
 */
export function pinLayerOf(
	input: PinLayerInput | null | undefined,
	host: RefObject<HTMLElement | null>,
): LinkLayer | null {
	if (!input) return null;
	const { pins, onOpen, onPlace, rotation } = input;
	return {
		tapAt: (at) => {
			if (!onPlace) return tapLinkAt(host.current, at, PIN_SELECTOR);
			const spot = spotAt(host.current, at, rotation);
			dropClickAfterTap();
			if (spot) onPlace(spot);
			return true;
		},
		over: (index) => (
			<>
				{onPlace && (
					<button
						type="button"
						data-pin-surface={index}
						aria-label={`Comment on the middle of page ${index + 1}`}
						className="pointer-events-none absolute inset-0 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
						// Only the keyboard and screen readers click it: a tap reaches the layer as `tapAt`.
						onClick={() => onPlace({ page: index, x: 0.5, y: 0.5 })}
					/>
				)}
				{pins
					.filter((pin) => pin.page === index)
					.map((pin) => {
						const at = shownSpot(pin, rotation);
						return (
							<button
								key={pin.id}
								type="button"
								data-page-pin=""
								aria-label={pin.label}
								className={`pointer-events-none absolute flex items-center gap-1 rounded-full bg-primary px-2 py-1 font-semibold text-2xs text-primary-foreground leading-none shadow-md outline-none focus-visible:ring-2 focus-visible:ring-ring ${pinCornerClass(at)}`}
								style={{
									left: `${at.x * 100}%`,
									top: `${at.y * 100}%`,
								}}
								onClick={() => onOpen(pin.id)}
							>
								<MessageSquare aria-hidden className="size-3" />
								{pin.count}
							</button>
						);
					})}
			</>
		),
	};
}
