import { BOOK_FILE_EXTENSIONS } from "@lesefluss/book-import";
import { cn } from "@lesefluss/ui/utils";
import { FileDown } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useFileDrop } from "../../contexts/file-drop-context";
import { IS_DESKTOP } from "../../utils/platform";
import { carries, FILES_DRAG_TYPE } from "../collections/drag-data";

const FORMATS = BOOK_FILE_EXTENSIONS.filter((ext) => ext !== "htm")
	.map((ext) => ext.toUpperCase())
	.join(", ");

/**
 * Shows while files are dragged over the desktop window and takes them over the
 * main area; the sidebar's collections take their own drops.
 */
export function FileDropOverlay() {
	const fileDrop = useFileDrop();
	const [isDragging, setIsDragging] = useState(false);
	const depth = useRef(0);
	const isEnabled = IS_DESKTOP && !!fileDrop;

	useEffect(() => {
		if (!isEnabled) return;
		const enter = (e: DragEvent) => {
			if (!e.dataTransfer || !carries(e.dataTransfer, FILES_DRAG_TYPE)) return;
			depth.current += 1;
			setIsDragging(true);
		};
		const leave = (e: DragEvent) => {
			if (!e.dataTransfer || !carries(e.dataTransfer, FILES_DRAG_TYPE)) return;
			depth.current = Math.max(0, depth.current - 1);
			if (depth.current === 0) setIsDragging(false);
		};
		const end = () => {
			depth.current = 0;
			setIsDragging(false);
		};
		window.addEventListener("dragenter", enter);
		window.addEventListener("dragleave", leave);
		window.addEventListener("drop", end);
		window.addEventListener("dragend", end);
		return () => {
			window.removeEventListener("dragenter", enter);
			window.removeEventListener("dragleave", leave);
			window.removeEventListener("drop", end);
			window.removeEventListener("dragend", end);
		};
	}, [isEnabled]);

	if (!isEnabled || !fileDrop) return null;
	return (
		<div
			data-testid="file-drop-target"
			aria-hidden={!isDragging}
			onDragOver={(e) => {
				if (!carries(e.dataTransfer, FILES_DRAG_TYPE)) return;
				e.preventDefault();
				e.dataTransfer.dropEffect = "copy";
			}}
			onDrop={(e) => {
				if (!carries(e.dataTransfer, FILES_DRAG_TYPE)) return;
				e.preventDefault();
				fileDrop.importFiles(Array.from(e.dataTransfer.files));
			}}
			className={cn(
				"fixed inset-0 z-40 flex items-center justify-center bg-background/80 p-6 backdrop-blur-sm md:left-[var(--side-nav-w)]",
				!isDragging && "pointer-events-none invisible",
			)}
		>
			<div className="pointer-events-none flex flex-col items-center gap-3 rounded-xl border-2 border-primary border-dashed px-10 py-8 text-center">
				<FileDown className="size-8 text-primary" aria-hidden />
				<p className="m-0 font-medium text-foreground text-lg">Drop to import</p>
				<p className="m-0 text-muted-foreground text-sm">{FORMATS}</p>
			</div>
		</div>
	);
}
