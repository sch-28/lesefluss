import { type ReactNode, type RefObject, useEffect, useState } from "react";
import { log } from "@/utils/log";
import type { PageLink, PageLinkTarget } from "./page-content";
import type { PageRenderer } from "./page-renderer";
import { tapLinkAt } from "./tap-link";

const labelOf = (target: PageLinkTarget) =>
	target.kind === "page" ? `Link to page ${target.page + 1}` : `Link to ${target.url}`;

/**
 * The page's links as buttons over it. They take no pointer, so a swipe or a
 * pan that starts on a link still moves the page; a tap reaches them through
 * `tapLinkAt`, the keyboard as any button.
 */
export function PageLinks({
	renderer,
	index,
	onLink,
}: {
	renderer: PageRenderer;
	index: number;
	onLink: (target: PageLinkTarget) => void;
}) {
	const [links, setLinks] = useState<PageLink[]>([]);
	useEffect(() => {
		setLinks([]);
		if (!renderer.links) return;
		let isLive = true;
		renderer.links(index).then(
			(found) => isLive && setLinks(found),
			(err) => log.warn("page-view", "the page's links could not be read:", err),
		);
		return () => {
			isLive = false;
		};
	}, [renderer, index]);
	return links.map(({ rect, target }, i) => (
		<button
			// biome-ignore lint/suspicious/noArrayIndexKey: a page's links never reorder
			key={i}
			type="button"
			data-page-link=""
			aria-label={labelOf(target)}
			title={target.kind === "web" ? target.url : undefined}
			className="pointer-events-none absolute rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
			style={{
				left: `${rect.x * 100}%`,
				top: `${rect.y * 100}%`,
				width: `${rect.width * 100}%`,
				height: `${rect.height * 100}%`,
			}}
			onClick={() => onLink(target)}
		/>
	));
}

export type LinkLayer = {
	tapAt: (at: { x: number; y: number }) => boolean;
	over: (index: number) => ReactNode;
};

/** A view's links, over its pages inside `host`; null when it takes none or the book has none. */
export function linkLayerOf(
	renderer: PageRenderer,
	onLink: ((target: PageLinkTarget) => void) | undefined,
	host: RefObject<HTMLElement | null>,
): LinkLayer | null {
	if (!onLink || !renderer.links) return null;
	return {
		tapAt: (at) => tapLinkAt(host.current, at),
		over: (index) => <PageLinks renderer={renderer} index={index} onLink={onLink} />,
	};
}
