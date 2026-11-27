import {
	AlertDialog,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@lesefluss/ui/alert-dialog";
import { Button } from "@lesefluss/ui/button";
import { useMutation } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "../../components/toast";
import { mergePageBooks } from "../../services/book-import/page-book-link";
import { duplicatePageBooks, type PageBookPair } from "../../services/db/queries/page-books";
import type { Book } from "../../services/db/schema";
import { pageProgressLabel } from "../../services/page-books";
import { scheduleSyncPush } from "../../services/sync";

const KEPT_BOTH_KEY = "page-book-pairs-kept";

const lowerFirst = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

const pairKey = ({ keep, drop }: PageBookPair) => `${keep.id}:${drop.id}`;

function readKeptBoth(): Set<string> {
	try {
		return new Set(JSON.parse(localStorage.getItem(KEPT_BOTH_KEY) ?? "[]") as string[]);
	} catch {
		return new Set();
	}
}

function rememberKeptBoth(keys: Set<string>) {
	try {
		localStorage.setItem(KEPT_BOTH_KEY, JSON.stringify([...keys]));
	} catch {}
}

/**
 * One library entry per file: page books of the same file, imported on two
 * devices, offer to become one. Both files here means a deliberate second
 * import on this device, which stays a copy like any other book.
 */
export function PageBookMergeDialog({ books }: { books: Book[] }) {
	const [keptBoth, setKeptBoth] = useState(readKeptBoth);
	const [notNow, setNotNow] = useState<ReadonlySet<string>>(new Set());
	const pair = useMemo(
		() =>
			duplicatePageBooks(books).find(
				(p) =>
					!(p.keep.filePath && p.drop.filePath) &&
					!keptBoth.has(pairKey(p)) &&
					!notNow.has(pairKey(p)),
			) ?? null,
		[books, keptBoth, notNow],
	);
	const closeForNow = (p: PageBookPair) => setNotNow((s) => new Set(s).add(pairKey(p)));
	const merge = useMutation({
		mutationFn: mergePageBooks,
		onSuccess: (merged, merging) => {
			closeForNow(merging);
			if (!merged) {
				toast.error("These books changed meanwhile, so both were kept");
				return;
			}
			scheduleSyncPush();
			toast.success(`Kept one "${merging.keep.title}"`);
		},
		onError: () => toast.error("Couldn't merge these books"),
	});
	const keepBoth = () => {
		if (!pair) return;
		const next = new Set(keptBoth).add(pairKey(pair));
		rememberKeptBoth(next);
		setKeptBoth(next);
	};
	if (!pair) return null;
	const further = pair.drop.wordPosition > pair.keep.wordPosition ? pair.drop : pair.keep;
	return (
		<AlertDialog
			open
			onOpenChange={(open) => {
				if (!open && !merge.isPending) closeForNow(pair);
			}}
		>
			<AlertDialogContent data-testid="page-book-merge">
				<AlertDialogHeader>
					<AlertDialogTitle>You already have this book</AlertDialogTitle>
					<AlertDialogDescription>
						"{pair.keep.title}" from your other device is the same file. Keep one book with the
						further place, {lowerFirst(pageProgressLabel(further))}, and both books' bookmarks?
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogCancel disabled={merge.isPending} onClick={keepBoth}>
						Keep both
					</AlertDialogCancel>
					<Button disabled={merge.isPending} onClick={() => merge.mutate(pair)}>
						{merge.isPending && <Loader2 className="size-4 animate-spin" />}
						Keep one
					</Button>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}
