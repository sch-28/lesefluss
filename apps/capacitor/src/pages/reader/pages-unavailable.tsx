import { Button } from "@lesefluss/ui/button";
import { Loader2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ERROR_TOASTS } from "@/pages/library/import-errors";
import { type AttachOutcome, addFileToPageBook } from "@/services/book-import/page-book-link";
import { pickFileFromPicker } from "@/services/book-import/sources/file-picker";
import type { Book } from "@/services/db/schema";
import { canKeepOriginals } from "@/services/originals";

type AddState =
	| { kind: "not-here" }
	| { kind: "preparing"; pct: number | null }
	| { kind: "refused"; outcome: Exclude<AttachOutcome, "attached"> }
	| { kind: "failed"; message: string };

const REFUSED: Record<Exclude<AttachOutcome, "attached">, string> = {
	different: "This is a different file, not this book. Nothing was changed.",
	gone: "This book is no longer in your library, so the file wasn't added.",
};

/** The pages of a book whose file is on another device: the kept place, and a way to add the file here. */
export function PagesUnavailable({ book, label }: { book: Book; label: string }) {
	const [state, setState] = useState<AddState>({ kind: "not-here" });
	const abort = useRef<AbortController | null>(null);
	useEffect(() => () => abort.current?.abort(), []);

	const addFile = async () => {
		const controller = new AbortController();
		abort.current = controller;
		try {
			const picked = await pickFileFromPicker();
			setState({ kind: "preparing", pct: null });
			const outcome = await addFileToPageBook(book, picked, {
				signal: controller.signal,
				onProgress: (pct) => setState({ kind: "preparing", pct }),
			});
			if (controller.signal.aborted) return;
			// Attached: the reader gains the file and draws the pages in place of this.
			setState(
				outcome === "attached" ? { kind: "preparing", pct: null } : { kind: "refused", outcome },
			);
		} catch (err) {
			if (controller.signal.aborted) return;
			const code = err instanceof Error ? err.message : "";
			if (code === "CANCELLED")
				setState((s) => (s.kind === "preparing" ? { kind: "not-here" } : s));
			else
				setState({
					kind: "failed",
					message: `${ERROR_TOASTS[code]?.msg ?? "Couldn't add this file"}.`,
				});
		}
	};
	const cancel = () => {
		abort.current?.abort();
		setState({ kind: "not-here" });
	};

	const isPreparing = state.kind === "preparing";
	return (
		<div className="flex max-w-sm flex-col items-center gap-3" data-testid="pages-unavailable">
			<p className="m-0 font-medium text-foreground">This file isn't on this device</p>
			<p className="m-0 text-sm" data-testid="page-placeholder-label">
				Your place, {label.charAt(0).toLowerCase()}
				{label.slice(1)}, is kept.
			</p>
			{(state.kind === "refused" || state.kind === "failed") && (
				<p
					role="alert"
					className="m-0 font-medium text-sm text-warning"
					data-testid="pages-unavailable-error"
				>
					{state.kind === "refused" ? REFUSED[state.outcome] : state.message}
				</p>
			)}
			{canKeepOriginals() ? (
				isPreparing ? (
					<div className="flex items-center gap-3">
						<p className="m-0 flex items-center gap-2 text-sm" role="status">
							<Loader2 className="size-4 animate-spin" />
							{state.pct === null ? "Adding the file…" : `Adding the file… ${state.pct}%`}
						</p>
						{/* Only a copy can stop: a small file is read and hashed in one go. */}
						{state.pct !== null && (
							<Button variant="secondary" size="sm" onClick={cancel}>
								Cancel
							</Button>
						)}
					</div>
				) : (
					<Button onClick={() => void addFile()}>
						{state.kind === "not-here" ? "Add the file" : "Choose another file"}
					</Button>
				)
			) : (
				<p className="m-0 text-sm">{ERROR_TOASTS.PAGE_FILES_UNSUPPORTED.msg}.</p>
			)}
		</div>
	);
}
