import { createFileRoute } from "@tanstack/react-router";
import { AudioWaveform } from "lucide-react";
import { AmbienceMixer } from "@/components/ambience/ambience-mixer";
import { RemovePiecesRow } from "@/components/ambience/remove-pieces-row";
import { StartStopButton } from "@/components/ambience/start-stop-button";
import { useAmbienceMix } from "@/components/ambience/use-ambience-mix";
import { PageHeader } from "@/components/app-shell/page-header";
import { LIST_ROW } from "@/components/list-row";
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
				<div className={LIST_ROW}>
					<p className="m-0 min-w-0 flex-1 text-muted-foreground text-sm">
						Heard only while a book is open
					</p>
					<StartStopButton mixer={mixer} />
				</div>
				<div className="bg-background pt-4">
					<AmbienceMixer mixer={mixer} />
				</div>
				<RemovePiecesRow />
			</PageBody>
		</div>
	);
}
