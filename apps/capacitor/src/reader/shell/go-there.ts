import { countPosition } from "../../services/telemetry/position-counts";
import type { PositionController } from "../position/controller";
import { offerPosition } from "./follow-toast";

/** Offers a position newer than the reader's with "Go there", counted as offered and, on the tap, as taken. */
export function offerNewerPosition(
	controller: PositionController,
	word: number,
	from: "Sync" | "Device",
) {
	countPosition(`offered${from}`);
	const taking: Pick<PositionController, "jump" | "navigate"> = {
		jump: (...move) => {
			countPosition(`taken${from}`);
			controller.jump(...move);
		},
		navigate: (...move) => {
			countPosition(`taken${from}`);
			controller.navigate(...move);
		},
	};
	const message = "Newer position from another device";
	offerPosition(taking, message, "Go there", word, from === "Device");
}
