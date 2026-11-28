import { useLayoutEffect } from "react";
import { customFrame } from "@/services/desktop";
import { NAV_ITEMS, useActiveNavTo } from "./nav-items";
import { useHasWindowBarHeader } from "./window-bar";
import { WindowControls } from "./window-controls";

/** Set on <html> while the bar shows: pushes the app's top inset below it (desktop.css). */
export const TITLE_BAR_CLASS = "window-title-bar";

/**
 * The frameless desktop window's title bar (LESE-126, mockup B): name, the page's
 * title and the window buttons; its empty space drags the window.
 */
export function TitleBar() {
	const frame = customFrame();
	const hasWindowBarHeader = useHasWindowBarHeader();
	const activeTo = useActiveNavTo();
	const title = NAV_ITEMS.find((item) => item.to === activeTo)?.label ?? "";
	const isShown = frame !== null && !hasWindowBarHeader;

	useLayoutEffect(() => {
		if (!isShown) return;
		document.documentElement.classList.add(TITLE_BAR_CLASS);
		return () => document.documentElement.classList.remove(TITLE_BAR_CLASS);
	}, [isShown]);

	if (!frame || !isShown) return null;
	return (
		<div
			data-window-drag
			className="fixed inset-x-0 top-0 z-[60] flex h-[var(--title-bar-h)] select-none items-center border-border border-b bg-sidebar text-xs"
		>
			<div className="flex w-[var(--side-nav-w)] shrink-0 items-center gap-2 px-3 font-semibold">
				<img
					src={`${import.meta.env.BASE_URL}icons/icon-192.png`}
					alt=""
					draggable={false}
					className="size-4 rounded"
				/>
				Lesefluss
			</div>
			<div className="min-w-0 flex-1 truncate text-center text-muted-foreground">{title}</div>
			<WindowControls frame={frame} />
		</div>
	);
}
