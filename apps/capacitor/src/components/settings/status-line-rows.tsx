import { READER_STATUS_ITEMS, type ReaderStatusItem } from "@lesefluss/core";
import { FilterChip } from "@lesefluss/ui/filter-chip";
import { ToggleRow } from "@/components/app-shell/toggle-row";
import { SettingsRow } from "@/components/settings/settings-row";
import { queryHooks } from "@/services/db/hooks";
import { statusLineFor, withStatusItem } from "@/services/reader-status-line";

const ITEM_LABELS: Record<ReaderStatusItem, string> = {
	page: "Page",
	percent: "Percent",
	chapterLeft: "Left in chapter",
	chapterTitle: "Chapter title",
	clock: "Clock",
	battery: "Battery",
};

/** The status line and what it shows: one setting for every book, on this device. */
export function StatusLineRows() {
	const { data: settings } = queryHooks.useSettings();
	const { mutate: save } = queryHooks.useSaveSettings();
	const { isOn, items } = statusLineFor(settings);
	return (
		<>
			<ToggleRow
				id="reader-status-line"
				title="Status line"
				subtitle="Page, chapter and time under the text while the bars are hidden. On this device only."
				checked={isOn}
				onCheckedChange={(on) => save({ readerStatusLine: on })}
			/>
			{isOn && (
				<SettingsRow stacked className="gap-2">
					<span className="text-foreground text-sm">Shows</span>
					<div className="flex flex-wrap gap-2">
						{READER_STATUS_ITEMS.map((item) => {
							const isShown = items.includes(item);
							const isLast = isShown && items.length === 1;
							return (
								<FilterChip
									key={item}
									selected={isShown}
									disabled={isLast}
									onClick={() => save({ readerStatusItems: withStatusItem(items, item, !isShown) })}
								>
									{ITEM_LABELS[item]}
								</FilterChip>
							);
						})}
					</div>
				</SettingsRow>
			)}
		</>
	);
}
