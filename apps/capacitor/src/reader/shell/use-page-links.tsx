import { useCallback, useState } from "react";
import { openLink } from "@/utils/open-link";
import type { PageLinkTarget } from "../pages/page-content";
import { LinkConfirm } from "./link-confirm";

/**
 * What a tap on a link in a page does: a page of the book is a jump there, with
 * Read here and Back as any jump; a web address opens only once the user has
 * seen it whole and said yes, since the file chose it.
 */
export function usePageLinks(jumpTo: ((page: number) => void) | null) {
	const [asked, setAsked] = useState<string | null>(null);
	const onLink = useCallback(
		(target: PageLinkTarget) => {
			if (target.kind === "page") jumpTo?.(target.page);
			else setAsked(target.url);
		},
		[jumpTo],
	);
	const confirm = <LinkConfirm url={asked} onOpen={openLink} onClose={() => setAsked(null)} />;
	return { onLink: jumpTo ? onLink : undefined, confirm };
}
