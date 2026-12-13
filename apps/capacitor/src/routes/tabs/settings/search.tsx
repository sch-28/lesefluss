import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Loader2, TextSearch } from "lucide-react";
import { useEffect, useState } from "react";
import { PageHeader } from "@/components/app-shell/page-header";
import { ToggleRow } from "@/components/app-shell/toggle-row";
import { LIST_ROW, LIST_ROW_LABEL, LIST_ROW_SUB, LIST_ROW_VALUE } from "@/components/list-row";
import { PageBody } from "@/components/page-body";
import { SettingsSection } from "@/components/settings/settings-section";
import { textIndexKeys } from "@/services/db/hooks/query-keys";
import { type TextIndexStatus, textIndex } from "@/services/search/text-index";
import { formatBytes } from "@/utils/format-bytes";
import { formatCount } from "@/utils/format-number";
import { log } from "@/utils/log";
import { IS_BROWSER } from "@/utils/platform";

export const Route = createFileRoute("/tabs/settings/search")({
	component: SearchSettings,
});

function searchableLine(status: TextIndexStatus): string {
	const { books, chapters } = status.counts;
	const line = `${formatCount(books.searchable)} of ${formatCount(books.total)} books`;
	if (chapters.total === 0) return line;
	return `${line}, ${formatCount(chapters.searchable)} of ${formatCount(chapters.total)} chapters`;
}

function SearchSettings() {
	const queryClient = useQueryClient();
	const { data: status } = useQuery({
		queryKey: textIndexKeys.status,
		queryFn: () => textIndex.status(),
	});
	const [requested, setRequested] = useState<boolean | null>(null);

	useEffect(
		() =>
			textIndex.subscribe(() => {
				void queryClient.invalidateQueries({ queryKey: textIndexKeys.status });
			}),
		[queryClient],
	);

	const toggle = async (enabled: boolean) => {
		setRequested(enabled);
		try {
			await textIndex.setEnabled(enabled);
		} catch (err) {
			log.warn("search", "could not switch the book text index:", err);
		} finally {
			await queryClient.invalidateQueries({ queryKey: textIndexKeys.status });
			setRequested(null);
		}
	};

	const available = status?.available !== false;
	const enabled = available && (requested ?? status?.enabled ?? true);
	const subtitle = !available
		? `Not available ${IS_BROWSER ? "in this browser" : "on this device"}. Titles, highlights, bookmarks and glossary still search.`
		: "Library search finds words inside your books. The index stays on this device.";

	return (
		<div className="bg-background">
			<PageHeader width="text" title="Search" icon={TextSearch} />
			<PageBody width="text">
				<SettingsSection title="Book text">
					<ToggleRow
						id="search-book-text"
						title="Search inside book text"
						subtitle={subtitle}
						checked={enabled}
						disabled={!status || !available || requested !== null}
						onCheckedChange={(value) => void toggle(value)}
					/>
					{available && (
						<>
							<StatusRow
								label="Searchable"
								sub={
									!status
										? undefined
										: !enabled
											? "Off"
											: status.building
												? "Indexing in the background"
												: "Up to date"
								}
								value={status ? searchableLine(status) : null}
							/>
							<StatusRow label="Index size" value={status ? formatBytes(status.sizeBytes) : null} />
						</>
					)}
				</SettingsSection>
			</PageBody>
		</div>
	);
}

function StatusRow({ label, sub, value }: { label: string; sub?: string; value: string | null }) {
	return (
		<div className={LIST_ROW}>
			<span className="flex min-w-0 flex-1 flex-col">
				<span className={LIST_ROW_LABEL}>{label}</span>
				{sub && <span className={LIST_ROW_SUB}>{sub}</span>}
			</span>
			{value === null ? (
				<Loader2 className="size-4 animate-spin text-muted-foreground" />
			) : (
				<span className={LIST_ROW_VALUE}>{value}</span>
			)}
		</div>
	);
}
