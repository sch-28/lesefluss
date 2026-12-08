import type React from "react";
import { useEffect, useRef, useState } from "react";
import { MAX_LISTED } from "./bulk-summary";

/**
 * What a delete is about to remove, named rather than counted.
 *
 * A selection survives a filter change, so the reader can be holding books that
 * are not on screen. A few names show at once; "and N more" opens the rest in
 * place, scrolling inside the dialog when long.
 */
export const ExpandableTitleList: React.FC<{ lines: readonly string[] }> = ({ lines }) => {
	const [isExpanded, setIsExpanded] = useState(false);
	const listRef = useRef<HTMLUListElement>(null);
	const shown = isExpanded ? lines : lines.slice(0, MAX_LISTED);
	const rest = lines.length - shown.length;

	// The button goes away on expand; focus moves to the list it opened, which scrolls by keyboard.
	useEffect(() => {
		if (isExpanded) listRef.current?.focus();
	}, [isExpanded]);

	return (
		<div className="text-left text-muted-foreground text-sm max-sm:text-center">
			<ul
				ref={listRef}
				aria-label="Items to delete"
				tabIndex={isExpanded ? 0 : undefined}
				className="max-h-[40vh] overflow-y-auto rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
			>
				{shown.map((line, index) => (
					// Two books can share a title, so the index keeps keys unique.
					// biome-ignore lint/suspicious/noArrayIndexKey: the list is static while the dialog is open
					<li key={index} className="break-words">
						{line}
					</li>
				))}
			</ul>
			{rest > 0 && (
				<button
					type="button"
					onClick={() => setIsExpanded(true)}
					className="relative mt-0.5 rounded-sm font-medium text-foreground underline underline-offset-2 outline-none before:absolute before:-inset-x-2 before:-inset-y-3 before:content-[''] hover:text-primary focus-visible:ring-2 focus-visible:ring-ring"
				>
					and {rest} more
				</button>
			)}
		</div>
	);
};
