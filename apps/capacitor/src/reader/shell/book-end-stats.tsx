import type React from "react";
import { CARD_SURFACE } from "@/components/card";
import { StatTile } from "@/components/stat-tile";
import { queryHooks } from "@/services/db/hooks";
import type { Book } from "@/services/db/schema";
import { buildJourney } from "@/services/stats/journey";
import { formatDayCount, formatDuration } from "@/utils/date-utils";
import { formatCount } from "@/utils/format-number";

/** Time read, sittings and days from the first sitting to the finish, from the book's real sittings; the row keeps its height while they load. */
export const EndStats: React.FC<{ book: Book }> = ({ book }) => {
	const { data, isPending } = queryHooks.useStatsBook(book.id);
	if (isPending) return <div aria-hidden className="h-16 w-full" />;
	if (!data || data.sessionCount === 0) return null;
	const { spanDays } = buildJourney({
		addedAt: book.addedAt,
		finishedAt: book.finishedAt,
		firstReadAt: data.firstReadAt,
		lastReadAt: data.lastReadAt,
	});
	const stats = [
		{ value: formatDuration(data.totalDurationMs), label: "read" },
		{
			value: formatCount(data.sessionCount),
			label: data.sessionCount === 1 ? "sitting" : "sittings",
		},
		...(spanDays === null ? [] : [{ value: formatDayCount(spanDays), label: "start to end" }]),
	];
	return (
		<div
			className={`${CARD_SURFACE} flex h-16 w-full items-center divide-x divide-border`}
			data-testid="book-end-stats"
		>
			{stats.map((stat) => (
				<StatTile key={stat.label} {...stat} size="sm" className="flex-1 px-1 text-center" />
			))}
		</div>
	);
};
