import type { BrowserWindow } from "electron";

// Size, position and maximised state across launches. A window saved on a monitor
// that is gone opens centred instead: a frameless window off-screen cannot be moved back.

export const DEFAULT_WIDTH = 1280;
export const DEFAULT_HEIGHT = 800;
export const MIN_WIDTH = 800;
export const MIN_HEIGHT = 600;
const SAVE_DEBOUNCE_MS = 400;
// Both axes must keep this much of the window on a display, so the title bar stays grabbable.
const MIN_VISIBLE = 80;

type Rect = { x: number; y: number; width: number; height: number };
type SavedState = { x?: number; y?: number; width: number; height: number; maximized: boolean };
export type InitialBounds = SavedState;

function visibleEnough(rect: Rect, area: Rect): boolean {
	const ix = Math.min(rect.x + rect.width, area.x + area.width) - Math.max(rect.x, area.x);
	const iy = Math.min(rect.y + rect.height, area.y + area.height) - Math.max(rect.y, area.y);
	return ix >= MIN_VISIBLE && iy >= MIN_VISIBLE;
}

export function parseSaved(value: unknown): SavedState | null {
	if (!value || typeof value !== "object") return null;
	const v = value as Partial<SavedState>;
	if (typeof v.width !== "number" || typeof v.height !== "number") return null;
	return {
		x: typeof v.x === "number" ? v.x : undefined,
		y: typeof v.y === "number" ? v.y : undefined,
		width: v.width,
		height: v.height,
		maximized: Boolean(v.maximized),
	};
}

export function chooseBounds(
	saved: SavedState | null,
	displays: { workArea: Rect }[],
): InitialBounds {
	if (!saved) return { width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT, maximized: false };
	const width = Math.max(MIN_WIDTH, Math.round(saved.width) || DEFAULT_WIDTH);
	const height = Math.max(MIN_HEIGHT, Math.round(saved.height) || DEFAULT_HEIGHT);
	const result: InitialBounds = { width, height, maximized: saved.maximized };
	if (typeof saved.x === "number" && typeof saved.y === "number") {
		const rect = { x: saved.x, y: saved.y, width, height };
		if (displays.some((d) => visibleEnough(rect, d.workArea))) {
			result.x = Math.round(saved.x);
			result.y = Math.round(saved.y);
		}
	}
	return result;
}

export function trackWindowState(win: BrowserWindow, save: (state: SavedState) => void): void {
	let timer: ReturnType<typeof setTimeout> | null = null;
	const saveNow = () => {
		if (win.isDestroyed()) return;
		// The un-maximised rect, so unmaximising after a restart lands where it was.
		const b = win.getNormalBounds();
		try {
			save({ x: b.x, y: b.y, width: b.width, height: b.height, maximized: win.isMaximized() });
		} catch (err) {
			console.warn("window-state: save failed:", err);
		}
	};
	const scheduleSave = () => {
		if (timer) clearTimeout(timer);
		timer = setTimeout(saveNow, SAVE_DEBOUNCE_MS);
	};
	for (const event of ["resize", "move", "maximize", "unmaximize"] as const)
		win.on(event as "resize", scheduleSave);
	win.on("close", () => {
		if (timer) clearTimeout(timer);
		saveNow();
	});
}
