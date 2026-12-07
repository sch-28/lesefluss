/**
 * Opening a picker, on either platform, and telling a dismissal apart from a
 * failure. Shared by the single-file and folder sources so the cancel handling
 * cannot drift between them.
 */

/**
 * Dismissing an Android picker rejects with the plugin's own message rather than
 * resolving with an empty selection, so the caller-facing `CANCELLED` code has to
 * be recovered here. Without it the message reaches the UI verbatim and backing
 * out of the picker raises an "Import Failed" alert.
 */
export async function pickOrCancel<T>(pick: () => Promise<T>): Promise<T> {
	try {
		return await pick();
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		if (/cancel/i.test(message)) throw new Error("CANCELLED");
		throw err;
	}
}

/**
 * Web file picker. `configure` sets `accept`, `multiple`, or `webkitdirectory`
 * on the input before it opens.
 *
 * Cancellation is detected two ways because neither alone is sufficient: the
 * `cancel` event is exact but only exists on recent engines, while the focus
 * heuristic (window regains focus with nothing picked) covers older ones. Firefox
 * returns focus before it fires `change`, so the heuristic waits
 * `FOCUS_CANCEL_GRACE_MS` and checks `input.files` itself before calling it a cancel.
 * The input sits hidden in the document while open: a detached input can be
 * garbage-collected while the dialog is up, and then `change` never fires.
 *
 * Rejects with `Error("CANCELLED")`.
 */
export const FOCUS_CANCEL_GRACE_MS = 1500;

export function openWebFilePicker(configure: (input: HTMLInputElement) => void): Promise<File[]> {
	return new Promise<File[]>((resolve, reject) => {
		const input = document.createElement("input");
		input.type = "file";
		input.hidden = true;
		configure(input);

		const picked = () => Array.from(input.files ?? []);
		let settled = false;
		const settle = (files: File[]) => {
			if (settled) return;
			settled = true;
			input.remove();
			if (files.length === 0) reject(new Error("CANCELLED"));
			else resolve(files);
		};
		input.addEventListener("change", () => settle(picked()), { once: true });
		input.addEventListener("cancel", () => settle([]), { once: true });
		window.addEventListener(
			"focus",
			() => setTimeout(() => settle(picked()), FOCUS_CANCEL_GRACE_MS),
			{ once: true },
		);

		document.body.append(input);
		input.click();
	});
}
