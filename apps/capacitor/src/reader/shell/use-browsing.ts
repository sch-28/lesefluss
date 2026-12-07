import { useEffect, useState } from "react";
import type { PositionController } from "../position/types";

export function useBrowsing(controller: PositionController) {
	const [browsing, setBrowsing] = useState(() => controller.browseAnchor() !== null);
	useEffect(() => {
		setBrowsing(controller.browseAnchor() !== null);
		return controller.onBrowse((event) => setBrowsing(event.kind === "enter"));
	}, [controller]);
	return browsing;
}
