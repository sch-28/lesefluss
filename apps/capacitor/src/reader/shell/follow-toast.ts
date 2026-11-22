import { toast } from "../../components/toast";
import type { PositionController } from "../position/controller";

export const FOLLOW_TOAST_MS = 10_000;

/** The one toast a position from another device shows; its action takes the reader to `word`. */
export function offerPosition(
	controller: PositionController,
	message: string,
	label: string,
	word: number,
) {
	toast.info(message, {
		id: "external-position",
		duration: FOLLOW_TOAST_MS,
		action: { label, onClick: () => controller.navigate(word, "jump") },
	});
}
