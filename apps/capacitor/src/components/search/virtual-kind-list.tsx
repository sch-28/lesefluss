import { useRef } from "react";
import { Virtualizer } from "virtua";
import { useScroller } from "@/pages/library/virtual-book-grid";
import type { KindList } from "./search-results";

const ROW_PX = 52;

/** One kind's rows virtualised against the app's page scroller. */
export const VirtualKindList: KindList = ({ items, row }) => {
	const anchor = useRef<HTMLDivElement>(null);
	const { scrollRef, startMargin } = useScroller(anchor);
	return (
		<div ref={anchor} className="-mx-2">
			<Virtualizer scrollRef={scrollRef} startMargin={startMargin} itemSize={ROW_PX}>
				{items.map(row)}
			</Virtualizer>
		</div>
	);
};
