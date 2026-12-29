import { cn } from "@lesefluss/ui/utils";
import { type ReactNode, type Ref, useId } from "react";
import { SECTION_TITLE } from "../section-header";

export function MixerSection({
	title,
	aside,
	children,
	ref,
	className,
}: {
	title: string;
	aside?: ReactNode;
	children: ReactNode;
	ref?: Ref<HTMLElement>;
	/** On the heading row. */
	className?: string;
}) {
	const titleId = useId();
	return (
		<section ref={ref} aria-labelledby={titleId} className="flex flex-col gap-2">
			<div className={cn("flex flex-wrap items-baseline justify-between gap-x-3", className)}>
				<h3 id={titleId} className={SECTION_TITLE}>
					{title}
				</h3>
				{aside}
			</div>
			{children}
		</section>
	);
}
