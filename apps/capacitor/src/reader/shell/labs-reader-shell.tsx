import { Button } from "@lesefluss/ui/button";
import { FlaskConical } from "lucide-react";
import { PageHeader } from "@/components/app-shell/page-header";
import { EmptyState } from "@/components/empty-state";
import { setNewReaderOn } from "@/services/reader-labs";

/**
 * The labs reader's entry point. It writes no reading position, so turning the
 * labs setting off hands the book back to the legacy reader at its stored word.
 */
export default function LabsReaderShell({ id }: { id: string }) {
	return (
		<div
			className="flex min-h-screen flex-col bg-background"
			data-testid="labs-reader"
			data-book-id={id}
		>
			<PageHeader width="text" title="Labs reader" backTo="/tabs/library" />
			<EmptyState
				icon={FlaskConical}
				title="New reader in labs"
				className="flex-1"
				action={
					<Button variant="outline" onClick={() => setNewReaderOn(false)}>
						Use the classic reader
					</Button>
				}
			>
				This book opened in the labs reader, which cannot show text yet.
			</EmptyState>
		</div>
	);
}
