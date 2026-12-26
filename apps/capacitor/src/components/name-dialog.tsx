import { Button } from "@lesefluss/ui/button";
import { Input, InputHitArea } from "@lesefluss/ui/input";
import type React from "react";
import { useEffect, useState } from "react";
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
}) => {
	const [name, setName] = useState(initialName);

	useEffect(() => {
		if (open) setName(initialName);
	}, [open, initialName]);

	const trimmed = name.trim();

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
					if (!trimmed) return;
					onSubmit(trimmed);
					onOpenChange(false);
				}}
			>
				<InputHitArea>
					<Input
						value={name}
						maxLength={maxLength}
						placeholder={fieldLabel}
						aria-label={fieldLabel}
						enterKeyHint="done"
						onChange={(e) => setName(e.target.value)}
					/>
				</InputHitArea>
				<div className="flex gap-2 md:justify-end">
					<Button
						type="button"
						variant="outline"
						className="flex-1 md:flex-none"
						onClick={() => onOpenChange(false)}
					>
						Cancel
					</Button>
					<Button type="submit" disabled={!trimmed} className="flex-1 md:flex-none">
						{confirmLabel}
					</Button>
				</div>
			</form>
		</EntryDialog>
	);
};
