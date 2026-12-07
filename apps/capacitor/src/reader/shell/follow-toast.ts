import { toast } from "../../components/toast";
import type { PositionController } from "../position/controller";

export const FOLLOW_TOAST_MS = 10_000;
const ID = "external-position";

export const dismissPosition = () => toast.dismiss(ID);

/** The one toast a position from another device shows; its action takes the reader to `word`, as a browse jump with Back when `asJump`. */
export function offerPosition(
	controller: Pick<PositionController, "jump" | "navigate">,
	message: string,
	label: string,
	word: number,
	asJump = false,
) {
	toast.info(message, {
		id: ID,
		duration: FOLLOW_TOAST_MS,
		action: {
			label,
			onClick: () => (asJump ? controller.jump(word, true) : controller.navigate(word, "jump")),
		},
	});
}
