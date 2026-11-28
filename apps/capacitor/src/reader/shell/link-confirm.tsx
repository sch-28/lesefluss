import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@lesefluss/ui/alert-dialog";

const hostOf = (url: string) => {
	try {
		return new URL(url).host;
	} catch {
		return url;
	}
};

/**
 * Asks before a web address a page links to opens, showing it whole. The host
 * stands on its own line, so a long address cannot push the part that decides
 * trust out of view.
 */
export function LinkConfirm({
	url,
	onOpen,
	onClose,
}: {
	url: string | null;
	onOpen: (url: string) => void;
	onClose: () => void;
}) {
	return (
		<AlertDialog open={url !== null} onOpenChange={(open) => !open && onClose()}>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>Open this link?</AlertDialogTitle>
					<AlertDialogDescription>
						The page links to a website outside the book.
					</AlertDialogDescription>
				</AlertDialogHeader>
				<p className="min-w-0 break-all font-medium text-sm" data-testid="page-link-host">
					{url && hostOf(url)}
				</p>
				<p
					className="max-h-40 overflow-y-auto break-all text-muted-foreground text-sm"
					data-testid="page-link-url"
				>
					{url}
				</p>
				<AlertDialogFooter>
					<AlertDialogCancel>Cancel</AlertDialogCancel>
					<AlertDialogAction
						onClick={() => {
							if (url) onOpen(url);
							onClose();
						}}
					>
						Open link
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}
