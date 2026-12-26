import { createPageLayout } from "../../layouts/page-layout";
import { createScrollLayout } from "../../layouts/scroll-layout";
import { stripInset } from "../browse-strip-inset";
import type { ReaderSession } from "../reader-session";
import type { LayoutOptions } from "../use-layout-view";

/** The layout a text view lays its book out in; `page` is null in scroll, `scroll` in pages. */
export function textLayout(
	{ renderer, controller }: ReaderSession,
	{ paginationStyle, pageTurnAnimation, pageTurnStyle, tapZones, margin, columns }: LayoutOptions,
) {
	if (paginationStyle === "page") {
		const page = createPageLayout(renderer, {
			margin,
			columns,
			animate: pageTurnAnimation,
			turnStyle: pageTurnStyle,
			tapZones,
		});
		return { page, scroll: null, layout: page };
	}
	const scroll = createScrollLayout(renderer, { jumpInsetPx: stripInset(controller) });
	return { page: null, scroll, layout: scroll };
}
