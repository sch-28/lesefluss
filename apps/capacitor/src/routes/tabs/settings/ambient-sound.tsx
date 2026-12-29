import { cn } from "@lesefluss/ui/utils";
import { createFileRoute } from "@tanstack/react-router";
import { AudioWaveform, BookOpen } from "lucide-react";
import { AmbienceMixer } from "@/components/ambience/ambience-mixer";
import { MixerStatus } from "@/components/ambience/mixer-status";
import { RemovePiecesRow } from "@/components/ambience/remove-pieces-row";
import { StartStopButton } from "@/components/ambience/start-stop-button";
import { useAmbienceMix } from "@/components/ambience/use-ambience-mix";
import { useStopWhenUnplugged } from "@/components/ambience/use-stop-when-unplugged";
import { PageHeader } from "@/components/app-shell/page-header";
import { ToggleRow } from "@/components/app-shell/toggle-row";
import { LIST_ROW } from "@/components/list-row";
import { PageBody, STICKY_BELOW_HEADER } from "@/components/page-body";
import { useAutoSaveSettings } from "@/hooks/use-auto-save-settings";
import { useAmbiencePreview, useSavedAmbience } from "@/services/ambience/use-ambience";

export const Route = createFileRoute("/tabs/settings/ambient-sound")({
	component: AmbientSoundSettings,
});

function AmbientSoundSettings() {
	useAmbiencePreview();
	useStopWhenUnplugged();
	const mixer = useAmbienceMix();
	const { isAutoStart } = useSavedAmbience();
	const { updateSetting } = useAutoSaveSettings();
	return (
		<div className="bg-background">
			<PageHeader width="text" title="Ambient sound" icon={AudioWaveform} />
			{/* The bar is the toast that offers Undo: the last sounds scroll clear of it. */}
			<PageBody width="text" fixedBar>
				<div
					className={cn(
						LIST_ROW,
						STICKY_BELOW_HEADER,
						"flex-wrap border-border border-b bg-background",
					)}
				>
					<MixerStatus mixer={mixer} />
					<StartStopButton mixer={mixer} />
				</div>
				<ToggleRow
					icon={BookOpen}
					title="Start when I open a book"
					subtitle="If you left it on. On this device only."
					checked={isAutoStart}
					onCheckedChange={(value) => updateSetting("ambienceAutoStart", value)}
				/>
				<div className="bg-background pt-4">
					<AmbienceMixer mixer={mixer} />
				</div>
				<RemovePiecesRow />
			</PageBody>
		</div>
	);
}
