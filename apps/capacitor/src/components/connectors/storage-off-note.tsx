import { Button } from "@lesefluss/ui/button";
import { queryHooks } from "@/services/db/hooks";
import { CARD_TILE } from "../card";

/** Settings › Your storage lists no connection while its switch is off on this device. */
export function StorageOffNote() {
	const { data: settings } = queryHooks.useSettings();
	const saveSettings = queryHooks.useSaveSettings();
	if (!settings || settings.useOwnStorage) return null;
	return (
		<div role="note" className={`${CARD_TILE} flex flex-col gap-2 text-sm`}>
			<p className="m-0">
				Your storage is off on this device, so what you received doesn't show in Settings › Your
				storage until you turn it on.
			</p>
			<Button
				variant="outline"
				className="self-start"
				disabled={saveSettings.isPending}
				onClick={() => saveSettings.mutate({ useOwnStorage: true })}
			>
				Turn it on
			</Button>
		</div>
	);
}
