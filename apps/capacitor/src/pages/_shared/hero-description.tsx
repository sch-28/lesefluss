import { useLayoutEffect, useRef, useState } from "react";

/** The More line's height (text-xs plus its padding), kept free below the clamp. */
const MORE_LINE = 24;

/** While folded the text is one run of equal lines, so the line count is also its
 *  height: no paragraph gaps, heading sizes or images. */
const FOLDED =
	"shrink-0 overflow-hidden [&_*]:!m-0 [&_*]:!text-sm [&_*]:!leading-relaxed [&_img]:hidden";

/**
 * The description in the hero column, filling whatever height the cover leaves
 * beside the title and facts, with More to unfold the rest in place.
 *
 * Basis 0 is what makes it fill rather than grow the hero: the column's height
 * comes from the cover and the other lines, and this takes what is left (at
 * least two lines). A line clamp rather than a height, so the last line ends in
 * an ellipsis instead of showing cut in half.
 */
export function HeroDescription({ children }: { children: React.ReactNode }) {
	const boxRef = useRef<HTMLDivElement>(null);
	const contentRef = useRef<HTMLDivElement>(null);
	const [isExpanded, setIsExpanded] = useState(false);
	const [clamp, setClamp] = useState<{
		lines: number;
		height: number;
		isOverflowing: boolean;
	} | null>(null);

	// Before paint: the first frame must not show the full text spilling over the actions.
	useLayoutEffect(() => {
		const box = boxRef.current;
		const content = contentRef.current;
		if (!box || !content || isExpanded) return;
		const measure = () => {
			const lineHeight = Number.parseFloat(getComputedStyle(content).lineHeight) || 20;
			const room = box.clientHeight - MORE_LINE;
			const lines = Math.max(1, Math.floor(room / lineHeight));
			const height = lines * lineHeight;
			setClamp({ lines, height, isOverflowing: content.scrollHeight > height + 1 });
		};
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(box);
		observer.observe(content);
		return () => observer.disconnect();
	}, [isExpanded]);

	const isOverflowing = clamp?.isOverflowing ?? false;
	return (
		<section
			ref={boxRef}
			aria-label="Description"
			className={isExpanded ? "mt-2 flex flex-col" : "mt-2 flex min-h-18 flex-[1_1_0] flex-col"}
			data-testid="detail-description"
		>
			<div
				ref={contentRef}
				className={isExpanded ? "text-sm leading-relaxed" : `${FOLDED} text-sm leading-relaxed`}
				style={
					isExpanded || !clamp
						? undefined
						: {
								display: "-webkit-box",
								WebkitBoxOrient: "vertical",
								WebkitLineClamp: clamp.lines,
								maxHeight: clamp.height,
							}
				}
			>
				{children}
			</div>
			{(isOverflowing || isExpanded) && (
				<button
					type="button"
					onClick={() => setIsExpanded((value) => !value)}
					className="-mb-1.5 self-start rounded-sm py-1.5 pr-4 text-primary text-xs underline underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-ring"
				>
					{isExpanded ? "Less" : "More"}
				</button>
			)}
		</section>
	);
}
