import { createPageLayout } from "../../layouts/page-layout";
import { createScrollLayout } from "../../layouts/scroll-layout";
import { stripInset } from "../browse-strip-inset";
import type { ReaderSession } from "../reader-session";
import type { LayoutOptions } from "../use-layout-view";

/** The layout a text view lays its book out in; `page` is null in scroll. */
export function textLayout(
	{ renderer, controller }: ReaderSession,
	{ paginationStyle, pageTurnAnimation, margin, columns }: LayoutOptions,
) {
	const page =
		paginationStyle === "page"
			? createPageLayout(renderer, { margin, columns, animate: pageTurnAnimation })
			: null;
	return {
		page,
		layout: page ?? createScrollLayout(renderer, { jumpInsetPx: stripInset(controller) }),
	};
}
