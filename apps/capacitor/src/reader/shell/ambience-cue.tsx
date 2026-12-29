import { AudioWaveform } from "lucide-react";
import { useContext } from "react";
import { mixLabel } from "@/components/ambience/sounds";
import { useHeardLayers, useSavedAmbience } from "@/services/ambience/use-ambience";
import { usePageDrawingContext } from "../pages/marks/page-drawing";
import { AmbienceContext } from "./ambience-context";

/**
 * Says that ambient sound is on where no header button shows it, one tap from the mixer's Stop button.
 * `.reader-nav-room` grows by its row, so it covers no text; silent, it keeps the row and nothing moves.
 */
export function AmbienceCue({ isHeaderHidden }: { isHeaderHidden: boolean }) {
	const context = useContext(AmbienceContext);
	const isDrawing = usePageDrawingContext()?.isOn ?? false;
	const { isRunning } = useSavedAmbience();
	const heard = useHeardLayers();
	if (!context || (context.hasHeaderButton && !isHeaderHidden)) return null;
	if (!isRunning) return null;
	return (
		<div className="reader-ambience-room">
			{heard.length > 0 && !isDrawing && (
				<button
					type="button"
					onClick={context.openMixer}
					className="relative inline-flex h-7 max-w-48 items-center gap-2 rounded-full border border-border bg-popover px-3 text-foreground text-xs before:absolute before:inset-x-0 before:-top-4 before:-bottom-2 before:content-[''] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
				>
					<AudioWaveform aria-hidden className="size-4 shrink-0 text-primary" />
					<span className="sr-only">Ambient sound is on. Open mixer: </span>
					<span className="truncate">{mixLabel(heard)}</span>
				</button>
			)}
		</div>
	);
}
