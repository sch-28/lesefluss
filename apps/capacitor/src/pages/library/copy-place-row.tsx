import { Card } from "@/components/card";
import {
	type CopyAccess,
	CopyAccessNotice,
	useCopyAccessChecked,
} from "@/components/connectors/copy-access";
import { LIST_ROW_LABEL } from "@/components/list-row";
import { ReservedCard } from "@/components/reserved-card";
import { hasCopyPlace } from "@/services/connectors/streamed-book";
import type { Book } from "@/services/db/schema";

/**
 * "File location" in Book details for a copy from a friend's storage, only
 * while it can't be read from there. A copy has no folder or move actions: the
 * place is its owner's.
 */
export function CopyPlaceRow({ book }: { book: Book }) {
	const access = useCopyAccessChecked(book);
	if (!hasCopyPlace(book) || book.filePath) return null;
	return (
		<ReservedCard
			isPending={access === undefined}
			shape={<CopyPlaceCard book={book} access="needs-access" />}
			className="mt-4"
		>
			{access ? <CopyPlaceCard book={book} access={access} className="mt-4" /> : null}
		</ReservedCard>
	);
}

function CopyPlaceCard({
	book,
	access,
	className,
}: {
	book: Book;
	access: CopyAccess;
	className?: string;
}) {
	return (
		<Card className={className} data-testid="copy-place-row">
			<p className={`${LIST_ROW_LABEL} m-0 font-medium`}>File location</p>
			<CopyAccessNotice book={book} access={access} />
		</Card>
	);
}
