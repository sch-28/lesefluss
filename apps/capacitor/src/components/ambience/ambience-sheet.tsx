import { drawerSnapPoints } from "@lesefluss/ui/drawer";
import { Switch } from "@lesefluss/ui/switch";
import { useEffect, useRef } from "react";
import { SheetOrDialog } from "../sheet-or-dialog";
import { AmbienceMixer } from "./ambience-mixer";
import { useAmbienceMix } from "./use-ambience-mix";

const SNAP_POINTS = drawerSnapPoints([1]);

export function AmbienceSheet({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
	const mixer = useAmbienceMix();
	const dropPreview = useRef(mixer.dropPreview);
	dropPreview.current = mixer.dropPreview;
	useEffect(() => {
		if (!isOpen) dropPreview.current();
	}, [isOpen]);
	return (
		<SheetOrDialog
			open={isOpen}
			onOpenChange={(open) => !open && onClose()}
			title="Ambient sound"
			action={
				<Switch
					checked={mixer.isOn}
					onCheckedChange={mixer.setOn}
					aria-label="Ambient sound"
					className="relative before:absolute before:-inset-2.5 before:content-['']"
				/>
			}
			snapPoints={SNAP_POINTS}
		>
			{/* The basis is the dialog's height, which must not follow the mix; the sheet fills its own. */}
			<div className="min-h-0 flex-1 basis-[44rem] overflow-y-auto bg-popover pt-2">
				<AmbienceMixer mixer={mixer} />
			</div>
		</SheetOrDialog>
	);
}
