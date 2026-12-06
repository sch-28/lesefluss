import { copyWithToast } from "../../components/copy-with-toast";

/** Copies the selected text as it reads; nothing is saved. */
export async function copySelection(text: string): Promise<void> {
	const trimmed = text.trim();
	if (!trimmed) return;
	await copyWithToast(trimmed, "Copied", "Could not copy the text");
}
