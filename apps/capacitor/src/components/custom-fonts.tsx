import { Button } from "@lesefluss/ui/button";
import { cn } from "@lesefluss/ui/utils";
import { Pencil, Plus, Trash2 } from "lucide-react";
import type React from "react";
import { useRef, useState } from "react";
import { queryHooks } from "../services/db/hooks";
import type { RemovedFont } from "../services/db/hooks/use-custom-fonts";
import { CUSTOM_FONT_ACCEPT, FONT_NAME_MAX } from "../theme/custom-fonts";
import type { FontFamily } from "../theme/reader-fonts";
import { log } from "../utils/log";
import { ShelfNameDialog } from "./smart-shelves/shelf-name-dialog";
import { toast } from "./toast";

/**
 * Adds a font file and picks it. The input stays mounted so tests and the file
 * picker reach it under `font-add-file`.
 */
export function AddFontButton({
	className,
	children,
	onAdded,
}: {
	className: string;
	children: React.ReactNode;
	onAdded?: () => void;
}) {
	const input = useRef<HTMLInputElement>(null);
	const { add } = queryHooks.useCustomFontMutations();
	const addFile = async (file: File) => {
		try {
			const result = await add.mutateAsync(file);
			if (!result.ok) {
				toast.error(result.message);
				return;
			}
			onAdded?.();
		} catch (err) {
			log.warn("fonts", "adding a font failed:", err);
			toast.error("The font could not be added.");
		}
	};
	return (
		<>
			<input
				ref={input}
				type="file"
				accept={CUSTOM_FONT_ACCEPT}
				className="hidden"
				data-testid="font-add-file"
				onChange={(e) => {
					const file = e.target.files?.[0];
					e.target.value = "";
					if (file) void addFile(file);
				}}
			/>
			<button
				type="button"
				onClick={() => input.current?.click()}
				disabled={add.isPending}
				className={className}
			>
				{children}
			</button>
		</>
	);
}

export function AddFontLabel({ compact = false }: { compact?: boolean }) {
	return (
		<>
			<Plus className={compact ? "size-4" : "size-5"} aria-hidden />
			<span className={compact ? "text-xs" : "text-sm"}>Add font</span>
		</>
	);
}

/**
 * Removes an added font, with Undo: getting it back otherwise needs the file
 * again. Awaited rather than per-call callbacks, as the card unmounts once the
 * font is gone.
 */
export function RemoveFontButton({
	font,
	className = "absolute top-1 right-1",
}: {
	font: FontFamily;
	/** Where it sits; by default the top right of a font card. */
	className?: string;
}) {
	const { remove, restore } = queryHooks.useCustomFontMutations();
	const undo = async (removed: RemovedFont) => {
		try {
			await restore.mutateAsync(removed);
		} catch (err) {
			log.warn("fonts", "restoring a font failed:", err);
			toast.error("The font could not be put back.");
		}
	};
	const onRemove = async () => {
		try {
			const removed = await remove.mutateAsync(font.value);
			if (removed)
				toast.success(`Removed "${font.name}"`, {
					action: { label: "Undo", onClick: () => void undo(removed) },
				});
		} catch (err) {
			log.warn("fonts", "removing a font failed:", err);
			toast.error("The font could not be removed.");
		}
	};
	return (
		<Button
			variant="ghost"
			size="icon"
			aria-label={`Remove ${font.name}`}
			disabled={remove.isPending}
			onClick={() => void onRemove()}
			className={cn("text-muted-foreground", className)}
		>
			<Trash2 className="size-4" aria-hidden />
		</Button>
	);
}

/** Renames an added font; the name comes from the font file and may read oddly. */
export function RenameFontButton({ font, className }: { font: FontFamily; className?: string }) {
	const [isOpen, setIsOpen] = useState(false);
	const { rename } = queryHooks.useCustomFontMutations();
	return (
		<>
			<Button
				variant="ghost"
				size="icon"
				aria-label={`Rename ${font.name}`}
				onClick={() => setIsOpen(true)}
				className={cn("text-muted-foreground", className)}
			>
				<Pencil className="size-4" aria-hidden />
			</Button>
			<ShelfNameDialog
				open={isOpen}
				onOpenChange={setIsOpen}
				title="Rename font"
				confirmLabel="Rename"
				initialName={font.name}
				fieldLabel="Font name"
				maxLength={FONT_NAME_MAX}
				onSubmit={(name) =>
					rename.mutate(
						{ id: font.value, name },
						{ onError: () => toast.error("The font could not be renamed.") },
					)
				}
			/>
		</>
	);
}
