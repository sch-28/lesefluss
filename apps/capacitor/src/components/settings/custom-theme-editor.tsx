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
import { useEffect, useId, useRef, useState } from "react";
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

type ColorErrors = Partial<Record<CustomThemeColorKey, boolean>>;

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
	const [codes, setCodes] = useState<CustomThemeColors>(initial.colors);
	const [errors, setErrors] = useState<ColorErrors>({});
	const [isColorTouched, setColorTouched] = useState(false);
	const [isConfirmOpen, setConfirmOpen] = useState(false);
	const nameId = useId();
	const fieldsRef = useRef<HTMLDivElement>(null);

	useEffect(() => {
		if (!open) return;
		setName(initial.name);
		setMode(initial.mode);
		setColors(initial.colors);
		setCodes(initial.colors);
		setErrors({});
		setColorTouched(false);
	}, [open, initial]);

	const cleanName = cleanThemeName(name);
	const checks = contrastChecks(colors);

	const changeMode = (next: ThemeSide) => {
		setMode(next);
		if (isNew && !isColorTouched) {
			setColors(DEFAULT_CUSTOM_COLORS[next]);
			setCodes(DEFAULT_CUSTOM_COLORS[next]);
		}
	};
	const changeCode = (key: CustomThemeColorKey, code: string) => {
		setColorTouched(true);
		setCodes((c) => ({ ...c, [key]: code }));
		const color = parseColorCode(code);
		if (!color) return;
		setErrors((e) => ({ ...e, [key]: false }));
		setColors((c) => ({ ...c, [key]: color }));
	};
	const checkCode = (key: CustomThemeColorKey) => {
		const color = parseColorCode(codes[key]);
		setErrors((e) => ({ ...e, [key]: !color }));
		if (color) setCodes((c) => ({ ...c, [key]: color }));
	};
	const save = () => onSave({ name: cleanName, mode, colors });
	const requestSave = () => {
		if (!cleanName) return;
		const badKeys = COLOR_FIELDS.map((f) => f.key).filter((key) => !parseColorCode(codes[key]));
		if (badKeys.length > 0) {
			setErrors(Object.fromEntries(badKeys.map((key) => [key, true])));
			fieldsRef.current?.querySelector<HTMLInputElement>(`[data-color="${badKeys[0]}"]`)?.focus();
			return;
		}
		if (isHardToRead(colors)) setConfirmOpen(true);
		else save();
	};

	return (
		<>
			<SheetOrDialog open={open} onOpenChange={onOpenChange} title={title}>
				<div
					className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 pb-4"
					data-testid="theme-editor"
				>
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
					<div ref={fieldsRef} className="grid grid-cols-2 gap-x-3 gap-y-2">
						{COLOR_FIELDS.map(({ key, label }) => (
							<ColorField
								key={key}
								name={key}
								label={label}
								color={colors[key]}
								code={codes[key]}
								hasError={!!errors[key]}
								onChange={(code) => changeCode(key, code)}
								onBlur={() => checkCode(key)}
							/>
						))}
					</div>
					<ThemePreview mode={mode} colors={colors} />
					<ul className="m-0 flex list-none flex-col gap-1 p-0" data-testid="theme-editor-contrast">
						{checks.map((check) => (
							<ContrastRow key={check.id} check={check} />
						))}
					</ul>
				</div>
				<div className="flex flex-col-reverse gap-2 border-border border-t px-4 pt-3 pb-4 sm:flex-row sm:justify-end">
					<Button variant="outline" onClick={() => onOpenChange(false)}>
						Cancel
					</Button>
					<Button onClick={requestSave} disabled={!cleanName} data-testid="theme-editor-save">
						Save theme
					</Button>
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

/** "#abc" and "abcdef" count too, as a colour code is often copied that way; null when it is none. */
export function parseColorCode(code: string): string | null {
	const digits = code.trim().replace(/^#/, "").toLowerCase();
	const full = digits.length === 3 ? [...digits].map((d) => d + d).join("") : digits;
	return HEX_COLOR_REGEX.test(`#${full}`) ? `#${full}` : null;
}

function ColorField({
	name,
	label,
	color,
	code,
	hasError,
	onChange,
	onBlur,
}: {
	name: CustomThemeColorKey;
	label: string;
	color: string;
	code: string;
	hasError: boolean;
	onChange: (code: string) => void;
	onBlur: () => void;
}) {
	const id = useId();
	const errorId = `${id}-error`;
	return (
		<div className="flex min-w-0 flex-col gap-1">
			<label htmlFor={id} className="text-muted-foreground text-xs">
				{label}
			</label>
			<div className="flex items-center gap-2">
				<input
					type="color"
					value={color}
					onChange={(e) => onChange(e.target.value)}
					aria-label={`${label} colour`}
					className="h-11 w-11 shrink-0 cursor-pointer rounded-md border border-input bg-transparent p-0"
				/>
				<InputHitArea className="min-w-0 flex-1">
					<Input
						id={id}
						data-color={name}
						value={code}
						maxLength={7}
						spellCheck={false}
						autoCapitalize="off"
						aria-invalid={hasError}
						aria-describedby={hasError ? errorId : undefined}
						className="min-w-0 font-mono"
						onChange={(e) => onChange(e.target.value.trim())}
						onBlur={onBlur}
					/>
				</InputHitArea>
			</div>
			{/* Always there, so an error does not move the buttons. */}
			<p id={errorId} className="m-0 min-h-4 text-destructive text-xs" role="alert">
				{hasError && `Not a code. Try ${color}.`}
			</p>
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
