import { cn } from "@lesefluss/ui/utils";
import { Trash2 } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { getMusicState, removeMusic, subscribeMusic } from "@/services/ambience/music";
import { formatBytes } from "@/utils/format-bytes";
import { LIST_ROW, LIST_ROW_LABEL } from "../list-row";
import { toast } from "../toast";

/** Frees the space the piano pieces take; no question first, they can be downloaded again. */
export function RemovePiecesRow() {
	const bytes = useSyncExternalStore(subscribeMusic, () => getMusicState().bytesPresent);
	const [isRemoving, setRemoving] = useState(false);
	const wasTapped = useRef(false);
	useEffect(() => {
		if (bytes > 0 || !wasTapped.current) return;
		wasTapped.current = false;
		// The row is gone; its counterpart is the Download button. Focus moved elsewhere stays there.
		if (document.activeElement !== document.body) return;
		document
			.querySelector<HTMLElement>("[data-music] button:not(:disabled)")
			?.focus({ preventScroll: true });
	}, [bytes]);
	if (bytes === 0) return null;

	const remove = async () => {
		wasTapped.current = true;
		setRemoving(true);
		const isGone = await removeMusic();
		setRemoving(false);
		if (isGone) return;
		wasTapped.current = false;
		toast.error("Couldn't remove the piano pieces");
	};
	return (
		<div className="mt-4 border-border border-t">
			<button
				type="button"
				className={cn(LIST_ROW, "w-full text-left hover:bg-muted disabled:opacity-50")}
				disabled={isRemoving}
				onClick={() => void remove()}
			>
				<Trash2 aria-hidden className="shrink-0 text-muted-foreground" />
				<span className={cn(LIST_ROW_LABEL, "tabular-nums")}>
					Remove piano pieces · {formatBytes(bytes)}
				</span>
			</button>
		</div>
	);
}
