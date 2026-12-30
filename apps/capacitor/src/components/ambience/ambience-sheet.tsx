import { drawerSnapPoints } from "@lesefluss/ui/drawer";
import { useEffect, useRef } from "react";
import { SheetOrDialog } from "../sheet-or-dialog";
import { AmbienceMixer } from "./ambience-mixer";
import { MixerStatus } from "./mixer-status";
import { StartStopButton } from "./start-stop-button";
import { useAmbienceMix } from "./use-ambience-mix";

const SNAP_POINTS = drawerSnapPoints([1]);

export function AmbienceSheet({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
	const mixer = useAmbienceMix();
	const latest = useRef(mixer);
	latest.current = mixer;
	useEffect(() => {
		if (isOpen) return;
		latest.current.dropPreview();
		latest.current.dropRequest();
	}, [isOpen]);
	return (
		<SheetOrDialog
			open={isOpen}
			onOpenChange={(open) => !open && onClose()}
			title="Ambient sound"
			action={<StartStopButton mixer={mixer} />}
			snapPoints={SNAP_POINTS}
		>
			<div className="flex shrink-0 px-4">
				<MixerStatus mixer={mixer} />
			</div>
			{/* The basis is the dialog's height, which must not follow the mix; the sheet fills its own. */}
			<div className="min-h-0 flex-1 basis-[44rem] overflow-y-auto bg-popover pt-2">
				<AmbienceMixer mixer={mixer} />
			</div>
		</SheetOrDialog>
	);
}
