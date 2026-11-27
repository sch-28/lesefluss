import { toast } from "../../components/toast";
import { copyToClipboard } from "../../utils/clipboard";

/** Copies the selected text as it reads; nothing is saved. */
export async function copySelection(text: string): Promise<void> {
	const trimmed = text.trim();
	if (!trimmed) return;
	if (await copyToClipboard(trimmed)) toast.success("Copied");
	else toast.error("Could not copy the text");
}
