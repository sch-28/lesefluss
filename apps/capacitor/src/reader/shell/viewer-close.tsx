import { DialogClose } from "@lesefluss/ui/dialog";
import { X } from "lucide-react";

/** A full-screen viewer's close: a 44px dark-backed disc, visible on a white image too. */
export function ViewerClose() {
	return (
		<DialogClose className="absolute top-[calc(var(--safe-top)+8px)] right-[calc(var(--safe-right)+8px)] flex size-11 items-center justify-center rounded-full bg-black/70 text-white ring-1 ring-white/50 focus-visible:outline-2 focus-visible:outline-white">
			<X className="size-5" aria-hidden />
			<span className="sr-only">Close</span>
		</DialogClose>
	);
}
