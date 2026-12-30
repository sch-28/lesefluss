import {
	CUSTOM_THEME_LIMIT,
	type CustomThemeContent,
	parseThemeFile,
	serializeThemeFile,
	THEME_FILE_MAX_BYTES,
	THEME_NAME_MAX,
	type ThemeFileError,
	type ThemeSide,
	themeFileName,
} from "@lesefluss/core";
import { Button } from "@lesefluss/ui/button";
import { cn } from "@lesefluss/ui/utils";
import { Check, Copy, FileUp, MoreHorizontal, Pencil, Plus, Share2, Trash2 } from "lucide-react";
import type React from "react";
import { useRef, useState } from "react";
import { useTheme } from "../../contexts/theme-context";
import { queryHooks } from "../../services/db/hooks";
import { exportTextFile } from "../../services/export";
import {
	type CustomTheme,
	DEFAULT_CUSTOM_COLORS,
	isHardToRead,
	newCustomThemeId,
	uniqueThemeName,
} from "../../theme/custom-theme";
import { DEFAULT_THEME_BY_MODE } from "../../theme/registry";
import { log } from "../../utils/log";
import { ActionSheet } from "../action-sheet";
import { toast } from "../toast";
import { CustomThemeEditor } from "./custom-theme-editor";
import { NavRow } from "./settings-row";

export const IMPORT_ERROR_MESSAGES: Record<ThemeFileError, string> = {
	"too-large": "This file is too large to be a theme. Nothing was imported.",
	"not-json": "This file is not a theme file. Nothing was imported.",
	"not-a-theme": "This file is not a Lesefluss theme. Nothing was imported.",
	"newer-version":
		"This theme comes from a newer version of Lesefluss. Update the app to import it.",
	invalid:
		"This theme file is broken: its name, mode or a colour is missing or not allowed, or it has fields a theme does not have. Nothing was imported.",
};

const LIMIT_MESSAGE = `You have ${CUSTOM_THEME_LIMIT} custom themes. Delete one to add another.`;

type EditorState = {
	title: string;
	initial: CustomThemeContent;
	isNew: boolean;
	/** The theme being edited; none for a new one. */
	editingId: string | null;
};

/** Create, edit, duplicate, export, import and delete custom themes, with the editor they open. */
/** `onAdded` hears of a theme the editor just created, to apply or confirm it. */
export function useCustomThemeActions(onAdded?: (theme: CustomTheme) => void) {
	const { customThemes, themeLight, themeDark, setTheme, checkEditedTheme } = useTheme();
	const { add, update, setDeleted } = queryHooks.useCustomThemeMutations();
	const saveSettings = queryHooks.useSaveSettings();
	const [editor, setEditor] = useState<EditorState | null>(null);
	const [isEditorOpen, setEditorOpen] = useState(false);
	const takenNames = (exceptId?: string) =>
		customThemes.filter((t) => t.id !== exceptId).map((t) => t.name);
	const isFull = customThemes.length >= CUSTOM_THEME_LIMIT;

	const openEditor = (state: EditorState) => {
		setEditor(state);
		setEditorOpen(true);
	};

	const create = (side: ThemeSide) => {
		if (isFull) return toast.error(LIMIT_MESSAGE);
		openEditor({
			title: "New theme",
			isNew: true,
			editingId: null,
			initial: {
				name: uniqueThemeName("My theme", takenNames()),
				mode: side,
				colors: DEFAULT_CUSTOM_COLORS[side],
			},
		});
	};

	const edit = (theme: CustomTheme) =>
		openEditor({ title: "Edit theme", isNew: false, editingId: theme.id, initial: theme });

	const addTheme = async (content: CustomThemeContent) => {
		const theme = { ...content, id: newCustomThemeId() };
		await add.mutateAsync(theme);
		return theme;
	};

	const save = async (content: CustomThemeContent) => {
		const id = editor?.editingId;
		try {
			if (id) {
				checkEditedTheme(id);
				await update.mutateAsync({
					...content,
					id,
					name: uniqueThemeName(content.name, takenNames(id)),
				});
			} else {
				if (isFull) return toast.error(LIMIT_MESSAGE);
				const added = await addTheme({
					...content,
					name: uniqueThemeName(content.name, takenNames()),
				});
				onAdded?.(added);
			}
			setEditorOpen(false);
		} catch (err) {
			log.warn("themes", "saving a custom theme failed:", err);
			toast.error("The theme could not be saved.");
		}
	};

	const duplicate = async (theme: CustomTheme) => {
		if (isFull) return toast.error(LIMIT_MESSAGE);
		const base = `${theme.name.slice(0, THEME_NAME_MAX - " copy".length).trimEnd()} copy`;
		try {
			const copy = await addTheme({ ...theme, name: uniqueThemeName(base, takenNames()) });
			toast.success(`Added "${copy.name}"`);
		} catch (err) {
			log.warn("themes", "duplicating a custom theme failed:", err);
			toast.error("The theme could not be copied.");
		}
	};

	const exportTheme = async (theme: CustomTheme) => {
		try {
			await exportTextFile(
				serializeThemeFile(theme),
				themeFileName(theme.name),
				"application/json",
				"Export theme",
			);
		} catch (err) {
			log.warn("themes", "exporting a custom theme failed:", err);
			toast.error("The theme could not be exported.");
		}
	};

	const remove = async (theme: CustomTheme) => {
		const sideKey = theme.mode === "light" ? "themeLight" : "themeDark";
		const wasInUse = (theme.mode === "light" ? themeLight : themeDark) === theme.id;
		try {
			await setDeleted.mutateAsync({ id: theme.id, deleted: true });
		} catch (err) {
			log.warn("themes", "deleting a custom theme failed:", err);
			return toast.error("The theme could not be deleted.");
		}
		if (wasInUse) setTheme(DEFAULT_THEME_BY_MODE[theme.mode]);
		toast.success(`Deleted "${theme.name}"`, {
			action: {
				label: "Undo",
				onClick: () => {
					setDeleted
						.mutateAsync({ id: theme.id, deleted: false })
						.then(() => {
							if (wasInUse) saveSettings.mutate({ [sideKey]: theme.id });
						})
						.catch((err) => log.warn("themes", "restoring a custom theme failed:", err));
				},
			},
		});
	};

	/** An untrusted file: anything but a valid theme is refused and changes nothing. */
	const importFile = async (file: File) => {
		if (file.size > THEME_FILE_MAX_BYTES) return toast.error(IMPORT_ERROR_MESSAGES["too-large"]);
		if (isFull) return toast.error(LIMIT_MESSAGE);
		let text: string;
		try {
			text = await file.text();
		} catch {
			return toast.error(IMPORT_ERROR_MESSAGES["not-json"]);
		}
		const parsed = parseThemeFile(text);
		if (!parsed.ok) return toast.error(IMPORT_ERROR_MESSAGES[parsed.error]);
		try {
			const theme = await addTheme({
				...parsed.theme,
				name: uniqueThemeName(parsed.theme.name, takenNames()),
			});
			if (isHardToRead(theme.colors)) {
				toast.warning(`Imported "${theme.name}". Its text is hard to read.`);
			} else {
				toast.success(`Imported "${theme.name}"`);
			}
		} catch (err) {
			log.warn("themes", "importing a custom theme failed:", err);
			toast.error("The theme could not be imported.");
		}
	};

	const editorElement = editor && (
		<CustomThemeEditor
			open={isEditorOpen}
			onOpenChange={setEditorOpen}
			title={editor.title}
			initial={editor.initial}
			isNew={editor.isNew}
			onSave={(content) => void save(content)}
		/>
	);

	return { create, edit, duplicate, exportTheme, remove, importFile, editorElement };
}

export type CustomThemeActions = ReturnType<typeof useCustomThemeActions>;

/** A custom theme's own colours, whatever theme is active. */
export function customSwatchStyle(theme: CustomThemeContent): React.CSSProperties {
	return {
		backgroundColor: theme.colors.background,
		color: theme.colors.foreground,
		borderColor: theme.colors.surface,
	};
}

/** The border every theme card on Appearance shares. */
export const themeCardFrame = (isChosen: boolean) =>
	cn(
		"flex min-w-0 flex-col overflow-hidden rounded-xl border-2 text-left transition-colors",
		isChosen ? "border-primary" : "border-border hover:border-muted-foreground/30",
	);

/** A theme card's sample text over its name: built-in, device and custom themes alike. */
export function ThemeCardFace({
	swatchClassName,
	swatchStyle,
	accentStyle,
	name,
	isChosen,
	sub,
	nameEnd,
	hasMenu = false,
}: {
	swatchClassName?: string;
	swatchStyle?: React.CSSProperties;
	/** The accent bar's colour; without it the bar is a tint of the text. */
	accentStyle?: React.CSSProperties;
	name: string;
	isChosen: boolean;
	sub?: React.ReactNode;
	/** Shown after the name when the card is not the chosen one. */
	nameEnd?: React.ReactNode;
	/** Leaves room for the card's ⋯ button at the bottom right. */
	hasMenu?: boolean;
}) {
	return (
		<>
			<span
				className={cn("flex h-20 flex-col gap-2 p-3 font-serif text-xs", swatchClassName)}
				style={swatchStyle}
			>
				<span
					className={cn("h-2.5 rounded-sm", !accentStyle && "bg-current/15")}
					style={accentStyle}
				/>
				{/* data-clips-text: a sample of the colours, cut on purpose (e2e layout check). */}
				<span data-clips-text className="line-clamp-2">
					Call me Ishmael. Some years ago…
				</span>
			</span>
			<span
				className={cn(
					"flex min-h-12 flex-1 flex-col justify-center bg-card py-2 pl-3 text-sm",
					hasMenu ? "pr-11" : "pr-3",
				)}
			>
				<span className="flex min-w-0 items-center gap-2">
					<span className="min-w-0 flex-1 hyphens-auto break-words font-medium text-foreground">
						{name}
					</span>
					{isChosen ? <Check className="size-4 shrink-0 text-primary" /> : nameEnd}
				</span>
				{sub}
			</span>
		</>
	);
}

export function CustomThemeCard({
	theme,
	isChosen,
	disabled,
	onPick,
	actions,
}: {
	theme: CustomTheme;
	isChosen: boolean;
	disabled: boolean;
	onPick: () => void;
	actions: CustomThemeActions;
}) {
	const [isMenuOpen, setMenuOpen] = useState(false);
	const isHard = isHardToRead(theme.colors);
	return (
		<div className={cn("relative", themeCardFrame(isChosen))} data-custom-theme-card={theme.id}>
			<button
				type="button"
				onClick={onPick}
				disabled={disabled}
				aria-pressed={isChosen}
				aria-label={`${theme.name}, ${theme.mode} theme${isHard ? ", hard to read" : ""}`}
				className={cn("flex min-w-0 flex-1 flex-col text-left", disabled && "opacity-50")}
			>
				<ThemeCardFace
					swatchStyle={customSwatchStyle(theme)}
					accentStyle={{ backgroundColor: theme.colors.accent }}
					name={theme.name}
					isChosen={isChosen}
					sub={isHard && <span className="text-warning text-xs">Hard to read</span>}
					hasMenu
				/>
			</button>
			<Button
				variant="ghost"
				size="icon"
				className="absolute right-1 bottom-2"
				aria-haspopup="menu"
				onClick={() => setMenuOpen(true)}
			>
				<MoreHorizontal aria-hidden />
				{/* Android names a menu button by its text and drops aria-label. */}
				<span className="sr-only">More for {theme.name}</span>
			</Button>
			<ActionSheet
				open={isMenuOpen}
				onOpenChange={setMenuOpen}
				title={theme.name}
				items={[
					{ label: "Edit", icon: Pencil, onSelect: () => actions.edit(theme) },
					{ label: "Duplicate", icon: Copy, onSelect: () => void actions.duplicate(theme) },
					{ label: "Export", icon: Share2, onSelect: () => void actions.exportTheme(theme) },
					{
						label: "Delete",
						icon: Trash2,
						destructive: true,
						onSelect: () => void actions.remove(theme),
					},
				]}
			/>
		</div>
	);
}

export function NewThemeCard({
	side,
	onCreate,
	disabled = false,
}: {
	side: ThemeSide;
	onCreate: () => void;
	disabled?: boolean;
}) {
	return (
		<button
			type="button"
			onClick={onCreate}
			disabled={disabled}
			aria-label={`New ${side} theme`}
			data-testid={`new-theme-card-${side}`}
			className="flex min-h-32 min-w-0 flex-col items-center justify-center gap-2 rounded-xl border-2 border-border border-dashed text-muted-foreground text-sm transition-colors hover:border-muted-foreground/30 hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
		>
			<Plus className="size-5" aria-hidden />
			New theme
		</button>
	);
}

/** The input stays mounted so tests and the file picker reach it under `theme-import-file`. */
export function ImportThemeRow({
	onFile,
	disabled = false,
}: {
	onFile: (file: File) => void;
	disabled?: boolean;
}) {
	const input = useRef<HTMLInputElement>(null);
	return (
		<>
			<NavRow
				icon={FileUp}
				title="Import theme"
				subtitle="A theme file someone shared, ending in .lesefluss-theme.json. It is added, not applied."
				onClick={() => input.current?.click()}
				inPlace
				disabled={disabled}
			/>
			<input
				ref={input}
				type="file"
				accept=".json,application/json"
				className="hidden"
				data-testid="theme-import-file"
				onChange={(e) => {
					const file = e.target.files?.[0];
					e.target.value = "";
					if (file) onFile(file);
				}}
			/>
		</>
	);
}
