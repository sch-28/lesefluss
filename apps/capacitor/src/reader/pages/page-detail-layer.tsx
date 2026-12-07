import { useRef } from "react";
import { useAttachedPage } from "./use-attached-page";
import type { PageDetail } from "./use-page-detail";

const percent = (fraction: number) => `${fraction * 100}%`;

/** A sharper drawing of part of a page, over that part. */
export function PageDetailLayer({ detail, filter }: { detail: PageDetail; filter: string }) {
	const holder = useRef<HTMLDivElement>(null);
	useAttachedPage(holder, detail.element);
	const { x, y, width, height } = detail.area;
	return (
		<div
			ref={holder}
			className="absolute"
			style={{
				left: percent(x),
				top: percent(y),
				width: percent(width),
				height: percent(height),
				...(filter && { filter }),
			}}
			data-testid="page-detail"
		/>
	);
}
