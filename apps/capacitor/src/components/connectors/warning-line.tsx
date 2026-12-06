import { cn } from "@lesefluss/ui/utils";
import { TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";

export function WarningLine({ children, className }: { children: ReactNode; className?: string }) {
	return (
		<p className={cn("m-0 flex gap-2 text-sm", className)}>
			<TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" />
			<span>{children}</span>
		</p>
	);
}
