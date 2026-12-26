import { Button } from "@lesefluss/ui/button";
import { cn } from "@lesefluss/ui/utils";
import { ImageUp, Loader2, type LucideIcon } from "lucide-react";
import type React from "react";
import { useId, useRef, useState } from "react";
import {
	IMAGE_UPLOAD_ACCEPT,
	type PickedImageResult,
} from "../services/covers/collection-cover-image";

type Props = {
	pickLabel: string;
	/** Shown under the buttons until a file is refused; it keeps the line's height for the reason. */
	hint: string;
	prepare: (file: Blob) => Promise<PickedImageResult>;
	onPick: (image: string | null) => void;
	reset?: { label: string; icon: LucideIcon };
	testId: string;
};

/** Pick a picture from a file, or reset it; a refused file shows its reason in the hint's place. */
export const ImagePickControls: React.FC<Props> = ({
	pickLabel,
	hint,
	prepare,
	onPick,
	reset,
	testId,
}) => {
	const fileInput = useRef<HTMLInputElement>(null);
	const hintId = useId();
	const [error, setError] = useState<string | null>(null);
	const [isReading, setReading] = useState(false);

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
	return (
		<div className="flex flex-col gap-2">
			<div className="flex flex-wrap gap-2">
				<Button
					type="button"
					variant="outline"
					size="sm"
					disabled={isReading}
					aria-describedby={hintId}
					onClick={() => fileInput.current?.click()}
				>
					{isReading ? <Loader2 className="animate-spin" /> : <ImageUp />}
					{pickLabel}
				</Button>
				{reset && ResetIcon && (
					<Button type="button" variant="ghost" size="sm" onClick={() => onPick(null)}>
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
			<p
				id={hintId}
				role={error ? "alert" : undefined}
				className={cn("m-0 text-xs", error ? "text-destructive" : "text-muted-foreground")}
			>
				{error ?? hint}
			</p>
		</div>
	);
};
