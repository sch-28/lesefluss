import { createFileRoute } from "@tanstack/react-router";
import { AudioWaveform } from "lucide-react";
import { AmbienceMixer } from "@/components/ambience/ambience-mixer";
import { useAmbienceMix } from "@/components/ambience/use-ambience-mix";
import { PageHeader } from "@/components/app-shell/page-header";
import { ToggleRow } from "@/components/app-shell/toggle-row";
import { PageBody } from "@/components/page-body";

export const Route = createFileRoute("/tabs/settings/ambient-sound")({
	component: AmbientSoundSettings,
});

function AmbientSoundSettings() {
	const mixer = useAmbienceMix();
	return (
		<div className="bg-background">
			<PageHeader width="text" title="Ambient sound" icon={AudioWaveform} />
			<PageBody width="text">
				<ToggleRow
					title="Ambient sound"
					subtitle="Plays while you read and stops when you leave the book"
					checked={mixer.isOn}
					onCheckedChange={mixer.setOn}
				/>
				<div className="bg-background pt-4">
					<AmbienceMixer mixer={mixer} />
				</div>
			</PageBody>
		</div>
	);
}
