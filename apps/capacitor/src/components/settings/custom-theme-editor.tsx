import {
	type CustomThemeColorKey,
	type CustomThemeColors,
	type CustomThemeContent,
	cleanThemeName,
	HEX_COLOR_REGEX,
	THEME_NAME_MAX,
	type ThemeSide,
} from "@lesefluss/core";
import { Button } from "@lesefluss/ui/button";
import { Input, InputHitArea } from "@lesefluss/ui/input";
import { SegmentedControl } from "@lesefluss/ui/segmented-control";
import { cn } from "@lesefluss/ui/utils";
import { TriangleAlert } from "lucide-react";
import type React from "react";
import { useEffect, useId, useState } from "react";
import {
	type ContrastCheck,
	contrastChecks,
	DEFAULT_CUSTOM_COLORS,
	deriveThemeTokens,
	isHardToRead,
} from "../../theme/custom-theme";
import { ConfirmDialog } from "../confirm-dialog";
import { SheetOrDialog } from "../sheet-or-dialog";

const SIDE_OPTIONS = [
	{ value: "light" as const, label: "Light" },
	{ value: "dark" as const, label: "Dark" },
];

const COLOR_FIELDS: { key: CustomThemeColorKey; label: string }[] = [
	{ key: "background", label: "Background" },
	{ key: "foreground", label: "Text" },
	{ key: "surface", label: "Surface" },
	{ key: "accent", label: "Accent" },
];

type Props = {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	title: string;
	/** What the editor starts from: a theme to edit or copy, or a new theme's defaults. */
	initial: CustomThemeContent;
	/** A new theme follows its side's default colours until a colour is changed. */
	isNew: boolean;
	onSave: (theme: CustomThemeContent) => void;
};

export function CustomThemeEditor({ open, onOpenChange, title, initial, isNew, onSave }: Props) {
	const [name, setName] = useState(initial.name);
	const [mode, setMode] = useState<ThemeSide>(initial.mode);
	const [colors, setColors] = useState<CustomThemeColors>(initial.colors);
	const [isColorTouched, setColorTouched] = useState(false);
	const [isConfirmOpen, setConfirmOpen] = useState(false);
	const nameId = useId();

	useEffect(() => {
		if (!open) return;
		setName(initial.name);
		setMode(initial.mode);
		setColors(initial.colors);
		setColorTouched(false);
	}, [open, initial]);

	const cleanName = cleanThemeName(name);
	const checks = contrastChecks(colors);

	const changeMode = (next: ThemeSide) => {
		setMode(next);
		if (isNew && !isColorTouched) setColors(DEFAULT_CUSTOM_COLORS[next]);
	};
	const changeColor = (key: CustomThemeColorKey, value: string) => {
		setColorTouched(true);
		setColors((c) => ({ ...c, [key]: value.toLowerCase() }));
	};
	const save = () => onSave({ name: cleanName, mode, colors });
	const requestSave = () => {
		if (!cleanName) return;
		if (isHardToRead(colors)) setConfirmOpen(true);
		else save();
	};

	return (
		<>
			<SheetOrDialog open={open} onOpenChange={onOpenChange} title={title}>
				<div className="flex flex-col gap-4 overflow-y-auto px-4 pb-4" data-testid="theme-editor">
					<div className="flex flex-col gap-1">
						<label htmlFor={nameId} className="text-muted-foreground text-xs">
							Name
						</label>
						<InputHitArea>
							<Input
								id={nameId}
								value={name}
								maxLength={THEME_NAME_MAX}
								onChange={(e) => setName(e.target.value)}
								aria-invalid={!cleanName}
								data-testid="theme-editor-name"
							/>
						</InputHitArea>
					</div>
					<SegmentedControl<ThemeSide>
						aria-label="Theme for"
						value={mode}
						onValueChange={changeMode}
						options={SIDE_OPTIONS}
					/>
					<div className="grid grid-cols-2 gap-3">
						{COLOR_FIELDS.map(({ key, label }) => (
							<ColorField
								key={key}
								label={label}
								value={colors[key]}
								onChange={(value) => changeColor(key, value)}
							/>
						))}
					</div>
					<ThemePreview mode={mode} colors={colors} />
					<ul className="m-0 flex list-none flex-col gap-1 p-0" data-testid="theme-editor-contrast">
						{checks.map((check) => (
							<ContrastRow key={check.id} check={check} />
						))}
					</ul>
					<div className="flex flex-col gap-2 md:pointer-fine:flex-row md:pointer-fine:justify-end">
						<Button variant="ghost" onClick={() => onOpenChange(false)}>
							Cancel
						</Button>
						<Button onClick={requestSave} disabled={!cleanName} data-testid="theme-editor-save">
							Save theme
						</Button>
					</div>
				</div>
			</SheetOrDialog>
			<ConfirmDialog
				open={isConfirmOpen}
				onOpenChange={setConfirmOpen}
				title="This theme is hard to read"
				description="Its text is below 3:1 against the background or the cards. Save it anyway? You can change it later, and Settings > Appearance always lists the default themes."
				confirmLabel="Save anyway"
				cancelLabel="Back to editing"
				onConfirm={save}
			/>
		</>
	);
}

function ColorField({
	label,
	value,
	onChange,
}: {
	label: string;
	value: string;
	onChange: (value: string) => void;
}) {
	const id = useId();
	const [draft, setDraft] = useState(value);
	useEffect(() => setDraft(value), [value]);
	const isValid = HEX_COLOR_REGEX.test(draft);
	return (
		<div className="flex min-w-0 flex-col gap-1">
			<label htmlFor={id} className="text-muted-foreground text-xs">
				{label}
			</label>
			<div className="flex items-center gap-2">
				<input
					type="color"
					value={value}
					onChange={(e) => onChange(e.target.value)}
					aria-label={`${label} colour`}
					className="h-11 w-11 shrink-0 cursor-pointer rounded-md border border-input bg-transparent p-0"
				/>
				<InputHitArea className="min-w-0 flex-1">
					<Input
						id={id}
						value={draft}
						maxLength={7}
						spellCheck={false}
						autoCapitalize="off"
						aria-invalid={!isValid}
						className="min-w-0 font-mono"
						onChange={(e) => {
							const next = e.target.value.trim();
							setDraft(next);
							if (HEX_COLOR_REGEX.test(next)) onChange(next);
						}}
						onBlur={() => setDraft(value)}
					/>
				</InputHitArea>
			</div>
		</div>
	);
}

/** The theme's derived tokens set on a box, so the preview is drawn by the same classes as the app. */
function ThemePreview({ mode, colors }: { mode: ThemeSide; colors: CustomThemeColors }) {
	const tokens = deriveThemeTokens(mode, colors) as React.CSSProperties;
	return (
		<div
			style={tokens}
			className="flex flex-col gap-3 rounded-xl border border-border bg-background p-4 text-foreground"
			data-testid="theme-editor-preview"
			aria-hidden
		>
			<p className="m-0 font-serif text-base text-foreground">
				Call me Ishmael. Some years ago, never mind how long precisely…
			</p>
			<div className="flex items-center gap-3 rounded-lg bg-card p-3">
				<div className="flex min-w-0 flex-1 flex-col gap-1">
					<span className="truncate font-medium text-card-foreground text-sm">Moby-Dick</span>
					<span className="truncate text-muted-foreground text-xs">Herman Melville · 42%</span>
				</div>
				<span className="rounded-md bg-primary px-3 py-1 font-medium text-primary-foreground text-xs">
					Read
				</span>
			</div>
			<div className="h-1.5 overflow-hidden rounded-full bg-muted">
				<div className="h-full w-2/5 bg-primary" />
			</div>
		</div>
	);
}

function ContrastRow({ check }: { check: ContrastCheck }) {
	const isLow = check.ratio < check.aim;
	return (
		<li className="flex items-center gap-2 text-sm">
			<span className="min-w-0 flex-1 truncate text-muted-foreground">{check.label}</span>
			<span className={cn("tabular-nums", isLow ? "text-warning" : "text-foreground")}>
				{check.ratio.toFixed(1)} : 1
			</span>
			{isLow && (
				<span className="flex items-center gap-1 text-warning text-xs">
					<TriangleAlert className="size-3.5" aria-hidden />
					hard to see
				</span>
			)}
		</li>
	);
}
