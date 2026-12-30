import { Button } from "@lesefluss/ui/button";
import { cn } from "@lesefluss/ui/utils";
import { ImageUp, Loader2, type LucideIcon } from "lucide-react";
import type React from "react";
import { useContext, useId, useRef, useState } from "react";
import { SyncContext } from "../contexts/sync-context-value";
import {
	IMAGE_UPLOAD_ACCEPT,
	type PickedImageResult,
} from "../services/covers/collection-cover-image";

type Props = {
	pickLabel: string;
	/** How the picture is fitted, for the hint under the buttons: "resized" or "cropped square". */
	fit: string;
	prepare: (file: Blob) => Promise<PickedImageResult>;
	onPick: (image: string | null) => void;
	/** A hidden reset keeps its room from sm up, so showing it never moves what follows (L-44). */
	reset?: { label: string; icon: LucideIcon; isShown: boolean };
	testId: string;
};

export function imagePickHint(fit: string, isSignedIn: boolean): string {
	return `A JPEG, PNG, WebP or GIF; it is ${fit}${isSignedIn ? " and synced" : ""}.`;
}

/** Pick a picture from a file, or reset it; a refused file shows its reason in the hint's place. */
export const ImagePickControls: React.FC<Props> = ({
	pickLabel,
	fit,
	prepare,
	onPick,
	reset,
	testId,
}) => {
	const fileInput = useRef<HTMLInputElement>(null);
	const hintId = useId();
	const [error, setError] = useState<string | null>(null);
	const [isReading, setReading] = useState(false);
	const isSignedIn = useContext(SyncContext)?.isLoggedIn ?? false;

	const pickFile = async (file: File | undefined) => {
		if (!file) return;
		setReading(true);
		setError(null);
		try {
			const result = await prepare(file);
			if (result.ok) onPick(result.image);
			else setError(result.reason);
		} finally {
			setReading(false);
		}
	};

	const ResetIcon = reset?.icon;
	const hint = imagePickHint(fit, isSignedIn);
	return (
		<div className="flex flex-col gap-2">
			<div className="flex flex-wrap gap-2">
				<Button
					type="button"
					variant="outline"
					size="sm"
					wrapLabel
					className="max-w-full"
					disabled={isReading}
					aria-describedby={hintId}
					onClick={() => fileInput.current?.click()}
				>
					{isReading ? <Loader2 className="animate-spin" /> : <ImageUp />}
					{pickLabel}
				</Button>
				{reset && ResetIcon && (
					<Button
						type="button"
						variant="ghost"
						size="sm"
						// Reserved only where it shares the pick button's line; on a phone it would wrap into an empty row.
						className={cn(!reset.isShown && "hidden sm:invisible sm:inline-flex")}
						aria-hidden={!reset.isShown || undefined}
						tabIndex={reset.isShown ? undefined : -1}
						onClick={() => {
							setError(null);
							onPick(null);
						}}
					>
						<ResetIcon />
						{reset.label}
					</Button>
				)}
			</div>
			<input
				ref={fileInput}
				type="file"
				accept={IMAGE_UPLOAD_ACCEPT}
				className="hidden"
				data-testid={testId}
				onChange={(e) => {
					void pickFile(e.target.files?.[0]);
					e.target.value = "";
				}}
			/>
			{/* Hint and reason share one cell: the taller of the two sets the height either way. */}
			<div className="grid text-xs">
				<p
					id={hintId}
					role={error ? "alert" : undefined}
					className={cn(
						"m-0 [grid-area:1/1]",
						error ? "text-destructive" : "text-muted-foreground",
					)}
				>
					{error ?? hint}
				</p>
				{error && (
					<p aria-hidden="true" className="invisible m-0 [grid-area:1/1]">
						{hint}
					</p>
				)}
			</div>
		</div>
	);
};
