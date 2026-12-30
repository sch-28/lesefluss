import { ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useState } from "react";
import type { JumpHistory } from "../position/jump-history";

/**
 * Earlier and Later: steps back and on through the spots the browse jumped from (§17 I27).
 * One jump's spot is the saved place, which Back already returns to, so they show from two on.
 * aria-disabled, not disabled, at an end: a disabled button drops the focus it holds.
 */
export function JumpSteps({ controller }: { controller: JumpHistory }) {
	const [steps, setSteps] = useState(controller.jumpSteps);
	useEffect(() => {
		setSteps(controller.jumpSteps());
		return controller.onJumpSteps(() => setSteps(controller.jumpSteps()));
	}, [controller]);
	if (steps.earlier + steps.later < 2) return null;
	const step = (by: 1 | -1, isAtEnd: boolean) => ({
		type: "button" as const,
		className: "reader-browse-strip-step",
		"aria-disabled": isAtEnd,
		onClick: () => !isAtEnd && controller.stepJump(by),
	});
	return (
		<>
			<button
				{...step(-1, steps.earlier === 0)}
				aria-label="Earlier place"
				data-testid="browse-step-back"
			>
				<span>
					<ChevronLeft aria-hidden />
					<span className="reader-browse-strip-step-label">Earlier</span>
				</span>
			</button>
			<button {...step(1, steps.later === 0)} aria-label="Later place" data-testid="browse-step-on">
				<span>
					<span className="reader-browse-strip-step-label">Later</span>
					<ChevronRight aria-hidden />
				</span>
			</button>
		</>
	);
}
