import type { PageOptions } from "@lesefluss/core";
import { useMemo, useSyncExternalStore } from "react";
import { useTheme } from "@/contexts/theme-context";
import type { Book } from "@/services/db/schema";
import type { PageLook } from "../pages/page-look";
import { listenerSet } from "./listener-set";
import { pageOptionsOf } from "./use-page-options";

export type LookOptions = Pick<PageOptions, "colours" | "contrast" | "brightness">;

/** A slider's value while it moves, shown on the page before it is saved. */
const previews = new Map<string, LookOptions>();
const listeners = listenerSet<void>();
const subscribe = (listener: () => void) => {
	const remove = listeners.add(listener);
	return () => void remove();
};

export function previewOf(bookId: string): LookOptions | null {
	return previews.get(bookId) ?? null;
}

/** Null ends the preview: the saved options show again. */
export function previewPageLook(bookId: string, patch: LookOptions | null): void {
	if (patch) previews.set(bookId, { ...previews.get(bookId), ...patch });
	else if (!previews.delete(bookId)) return;
	listeners.emit();
}

/** On an e-ink display only contrast applies: colour filters and brightness do not show there. */
export function lookOf(options: LookOptions, isEink: boolean): PageLook {
	return {
		colours: isEink ? null : (options.colours ?? null),
		contrast: options.contrast ?? 100,
		brightness: isEink ? 100 : (options.brightness ?? 100),
	};
}

/** How this book's pages show on this device: its synced options under any preview. */
export function usePageLook(book: Pick<Book, "id" | "pageOptions">): PageLook {
	const { isEinkMode } = useTheme();
	const preview = useSyncExternalStore(subscribe, () => previewOf(book.id));
	const { colours, contrast, brightness } = pageOptionsOf(book);
	return useMemo(
		() => lookOf({ colours, contrast, brightness, ...preview }, isEinkMode),
		[colours, contrast, brightness, preview, isEinkMode],
	);
}
