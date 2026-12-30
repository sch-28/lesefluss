import { cn } from "@lesefluss/ui/utils";
import { useLayoutEffect, useRef, useState } from "react";
import { LinkedText } from "./linked-text";

/** While folded the paragraphs run on as one block, so the clamp counts plain lines. */
const FOLDED = "line-clamp-3 [&_p]:inline [&_p+p]:before:content-['_']";

/**
 * A description at full width under a detail page's header: three lines with More to unfold the
 * rest in place. Addresses in it wrap anywhere and open outside the app.
 */
export function ClampedDescription({ text }: { text: string }) {
	const contentRef = useRef<HTMLDivElement>(null);
	const [isExpanded, setIsExpanded] = useState(false);
	const [isOverflowing, setIsOverflowing] = useState(false);

	// biome-ignore lint/correctness/useExhaustiveDependencies: new text can overflow a box that keeps its size
	useLayoutEffect(() => {
		const content = contentRef.current;
		if (!content || isExpanded) return;
		const measure = () => setIsOverflowing(content.scrollHeight > content.clientHeight + 1);
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(content);
		return () => observer.disconnect();
	}, [isExpanded, text]);

	return (
		<section
			aria-label="Description"
			className="mt-4 flex max-w-prose flex-col"
			data-testid="detail-description"
		>
			<div
				ref={contentRef}
				className={cn(
					"text-muted-foreground text-sm leading-relaxed [overflow-wrap:anywhere] [&_p]:m-0",
					isExpanded ? "[&_p+p]:mt-3" : FOLDED,
				)}
			>
				{text
					.trim()
					.split(/\n\s*\n/)
					.map((paragraph, i) => (
						// biome-ignore lint/suspicious/noArrayIndexKey: paragraphs of one fixed text
						<p key={i}>
							<LinkedText text={paragraph} />
						</p>
					))}
			</div>
			{(isOverflowing || isExpanded) && (
				<button
					type="button"
					onClick={() => setIsExpanded((value) => !value)}
					className="-mb-2 min-h-11 self-start rounded-sm pr-4 text-primary text-sm underline underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-ring"
				>
					{isExpanded ? "Less" : "More"}
				</button>
			)}
		</section>
	);
}
