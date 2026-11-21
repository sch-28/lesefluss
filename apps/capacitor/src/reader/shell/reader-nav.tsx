import { Button } from "@lesefluss/ui/button";
import type { ReactNode } from "react";
import type { PositionController } from "../position/controller";

type Props = {
	browsing: boolean;
	controller: PositionController | undefined;
	children?: ReactNode;
};

/** The modes and, while browsing, the way back; layout and text size are in the header's Aa. */
export function ReaderNav({ browsing, controller, children }: Props) {
	return (
		<nav className="flex flex-wrap items-center justify-center gap-3 pt-3" aria-label="Reading">
			{children}
			{browsing && (
				<>
					<Button variant="outline" onClick={() => controller?.back()}>
						Back
					</Button>
					<Button variant="outline" onClick={() => controller?.readFromHere()}>
						Read from here
					</Button>
				</>
			)}
		</nav>
	);
}
