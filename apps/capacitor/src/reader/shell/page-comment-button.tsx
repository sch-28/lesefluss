import { IconButton } from "@lesefluss/ui/icon-button";
import { MessageSquarePlus } from "lucide-react";

export type PageCommentControl = { isPlacing: boolean; toggle: () => void };

/** Arms "Tap a spot"; `data-page-comment-button` is where focus returns after the composer. */
export function PageCommentButton({
	control,
	disabled,
}: {
	control: PageCommentControl;
	disabled: boolean;
}) {
	return (
		<IconButton
			aria-label="Comment on a spot"
			title="Comment on a spot"
			aria-pressed={control.isPlacing}
			disabled={disabled}
			onClick={control.toggle}
			data-testid="page-comment-button"
			data-page-comment-button=""
		>
			<MessageSquarePlus aria-hidden />
		</IconButton>
	);
}
