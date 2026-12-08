import { LayoutGrid } from "lucide-react";
import { ToggleRow } from "@/components/app-shell/toggle-row";
import { SettingsSection } from "@/components/settings/settings-section";

/** The AppImage's app menu entry (LESE-398); nothing outside an AppImage, where `exists` is null. */
export function DesktopAppMenuRow({
	exists,
	pending,
	onChange,
}: {
	exists: boolean | null | undefined;
	pending: boolean | undefined;
	onChange: (enabled: boolean) => void;
}) {
	if (exists === null || exists === undefined) return null;
	return (
		<SettingsSection title="App menu">
			<ToggleRow
				id="desktop-app-menu"
				icon={LayoutGrid}
				title="Show in the app menu"
				subtitle="Adds Lesefluss to your launcher. Keep the AppImage outside Downloads: the entry follows it when it moves, and updates replace it in place."
				checked={pending ?? exists}
				disabled={pending !== undefined}
				onCheckedChange={onChange}
			/>
		</SettingsSection>
	);
}
