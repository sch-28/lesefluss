import { Layers } from "lucide-react";
import type React from "react";
import { formatSeriesNumber } from "../../components/collections/series-numbering";
import type { MembershipDetail } from "../../services/db/queries/collections";

export const SHOWN_LINKS = 2;

export type BookCollectionLinks = {
	ordered: MembershipDetail[];
	/** The card collection the library list shows this book under, if any. */
	card: MembershipDetail | null;
};

export function bookCollectionLinks(
	details: readonly MembershipDetail[] | undefined,
): BookCollectionLinks {
	const list = details ?? [];
	return {
		ordered: list.filter((d) => d.ordered),
		card: list.find((d) => d.isCard) ?? null,
	};
}

export const linkLabel = (d: MembershipDetail) =>
	d.number === null ? d.name : `${d.name} ${formatSeriesNumber(d.number)}`;

type LinkProps = {
	detail: MembershipDetail;
	onOpen: (collectionId: string) => void;
	testId?: string;
};

export const CollectionLink: React.FC<LinkProps> = ({ detail, onOpen, testId }) => (
	<button
		type="button"
		data-testid={testId}
		onClick={() => onOpen(detail.collectionId)}
		className="inline-flex items-center gap-1 text-primary underline underline-offset-2"
	>
		<Layers className="size-3" aria-hidden />
		{linkLabel(detail)}
	</button>
);
