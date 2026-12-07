import type React from "react";

const skeletonLines = Array.from({ length: 40 }, (_, i) => ({
	width: `${60 + ((i * 17) % 35)}%`,
	marginBottom: i % 4 === 3 ? "20px" : "10px",
}));

/** Placeholder text lines while a book opens; both readers show it in place of the text. */
export const ReaderSkeleton: React.FC<{ style?: React.CSSProperties }> = ({ style }) => (
	<div
		style={{
			padding: "16px 20px",
			height: "100%",
			overflow: "hidden",
			maxWidth: "var(--reader-column, none)",
			marginInline: "auto",
			...style,
		}}
	>
		{skeletonLines.map((lineStyle, i) => (
			// biome-ignore lint/suspicious/noArrayIndexKey: static style array, index is stable
			<div key={i} className="reader-skeleton-line" style={lineStyle} />
		))}
	</div>
);
