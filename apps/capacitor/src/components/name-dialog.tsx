import { Button } from "@lesefluss/ui/button";
import { Input, InputHitArea } from "@lesefluss/ui/input";
import { cn } from "@lesefluss/ui/utils";
import type React from "react";
import { useEffect, useId, useState } from "react";
import { EntryDialog } from "./entry-dialog";

type Props = {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	title: string;
	confirmLabel: string;
	initialName?: string;
	onSubmit: (name: string) => void;
	/** The field's placeholder and accessible name. */
	fieldLabel: string;
	maxLength: number;
	/** Why a name cannot be used, shown under the field; without it the field just stops at `maxLength`. */
	problemOf?: (name: string) => string | null;
	/** What will happen with a name that can be used, shown in the same place. */
	hintOf?: (name: string) => string | null;
};

/** Names or renames one thing. */
export const NameDialog: React.FC<Props> = ({
	open,
	onOpenChange,
	title,
	confirmLabel,
	initialName = "",
	onSubmit,
	fieldLabel,
	maxLength,
	problemOf,
	hintOf,
}) => {
	const problemId = useId();
	const [name, setName] = useState(initialName);

	useEffect(() => {
		if (open) setName(initialName);
	}, [open, initialName]);

	const trimmed = name.trim();
	const problem = problemOf?.(name) ?? null;
	const hint = problem === null ? (hintOf?.(name) ?? null) : null;
	const canSubmit = trimmed !== "" && problem === null;

	// A form, so the keyboard's action key submits through the browser's own implicit submission.
	return (
		<EntryDialog
			open={open}
			onOpenChange={onOpenChange}
			title={title}
			contentClassName="sm:max-w-sm"
		>
			<form
				className="flex flex-col gap-4"
				onSubmit={(e) => {
					e.preventDefault();
					if (!canSubmit) return;
					onSubmit(trimmed);
					onOpenChange(false);
				}}
			>
				<InputHitArea>
					<Input
						value={name}
						maxLength={problemOf ? undefined : maxLength}
						aria-invalid={problem !== null || undefined}
						aria-describedby={problemOf && problemId}
						placeholder={fieldLabel}
						aria-label={fieldLabel}
						enterKeyHint="done"
						onFocus={(e) => e.target.select()}
						onChange={(e) => setName(e.target.value)}
					/>
				</InputHitArea>
				{problemOf && (
					<p
						id={problemId}
						role="alert"
						className={cn(
							"m-0 -mt-2 min-h-4 break-words text-xs",
							problem ? "text-destructive" : "text-muted-foreground",
						)}
					>
						{problem ?? hint}
					</p>
				)}
				<div className="flex gap-2 md:justify-end">
					<Button
						type="button"
						variant="outline"
						className="flex-1 md:flex-none"
						onClick={() => onOpenChange(false)}
					>
						Cancel
					</Button>
					<Button type="submit" disabled={!canSubmit} className="flex-1 md:flex-none">
						{confirmLabel}
					</Button>
				</div>
			</form>
		</EntryDialog>
	);
};
