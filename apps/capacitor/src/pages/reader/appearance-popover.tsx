import { SETTING_CONSTRAINTS, type ThemeSide } from "@lesefluss/core";
import { IconButton } from "@lesefluss/ui/icon-button";
import { Popover, PopoverAnchor, PopoverContent } from "@lesefluss/ui/popover";
import { SegmentedControl } from "@lesefluss/ui/segmented-control";
import { Stepper } from "@lesefluss/ui/stepper";
import { cn } from "@lesefluss/ui/utils";
import { useNavigate } from "@tanstack/react-router";
import { Check, ChevronLeft, ChevronRight, Palette } from "lucide-react";
import type React from "react";
import { useState } from "react";
import {
	COMPACT_LABEL,
	ModeSwitch,
	ThemeCards,
	themeCardActionClass,
} from "../../components/appearance-pickers";
import { AddFontButton, AddFontLabel, RemoveFontButton } from "../../components/custom-fonts";
import {
	ColumnsControl,
	layoutSummary,
	SCROLL_COLUMNS_NOTE,
	TextWidthControl,
} from "../../components/reader-columns-pickers";
import { PAGINATION_STYLE_OPTIONS } from "../../components/rsvp-pickers";
import { useTheme } from "../../contexts/theme-context";
import {
	type SpacingPreset,
	spacingPresetOf,
	useAppearanceSettings,
} from "../../hooks/use-appearance-settings";
import { IS_READER_WINDOW_SUPPORTED } from "../../services/reader-window";
import { isCustomFontId } from "../../theme/custom-fonts";
import { themesFor } from "../../theme/registry";
import { BrightnessControl, BrightnessSummary } from "./brightness-control";
import { HEADER_MENU_OFFSET } from "./header-menu-offset";

const { READER_FONT_SIZE } = SETTING_CONSTRAINTS;

const SPACING_OPTIONS = [
	{ value: "compact", label: "Compact" },
	{ value: "normal", label: "Normal" },
	{ value: "airy", label: "Airy" },
] as const satisfies readonly { value: SpacingPreset; label: string }[];

const LAYOUT_OPTIONS = PAGINATION_STYLE_OPTIONS.map((o) => ({ value: o.value, label: o.label }));

interface Props {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	/** The header's Aa button, which the popover points at. */
	anchor: React.ReactNode;
	onOpenAllSettings: () => void;
	/** False in page view: font, spacing and layout do not change a page. */
	hasTextRows?: boolean;
	/** A book with both text and pages: its Show row, second; Spacing then moves to Settings to keep five rows. */
	viewRow?: React.ReactNode;
	/** A page book's own options: the last row then opens them, and Settings moves in there. */
	pageOptions?: React.ReactNode;
	/** Page view's colours, contrast and brightness: a row in More page options opens them. */
	pageLook?: PageEntry | null;
	/** Pairing options that would push More page options past five rows: a row there opens them. */
	pageOrder?: PageEntry | null;
	/** The reader on a wide window: Layout opens a view with Scroll/Page, Columns and Text width. */
	hasLayoutView?: boolean;
}

type PageEntry = { label: string; summary: string; rows: React.ReactNode };

const GROUP_LABEL = "text-muted-foreground text-xs";

/**
 * Five rows, the ui_rules cap for a popover: theme, font with size, spacing
 * preset, scroll or page, and More settings. Everything finer lives in
 * Settings › Reader.
 */
const AppearancePopover: React.FC<Props> = ({
	open,
	onOpenChange,
	anchor,
	onOpenAllSettings,
	hasTextRows = true,
	viewRow = null,
	pageOptions = null,
	pageLook = null,
	pageOrder = null,
	hasLayoutView = false,
}) => {
	const [subView, setSubView] = useState<
		"font" | "page" | "look" | "order" | "brightness" | "layout" | null
	>(null);
	const setPickingFont = (isPicking: boolean) => setSubView(isPicking ? "font" : null);
	const handleOpenChange = (next: boolean) => {
		if (!next) setSubView(null);
		onOpenChange(next);
	};
	const {
		selectedTheme,
		activeSide,
		setTheme,
		appearanceMode,
		setAppearanceMode,
		customThemes,
		systemThemes,
	} = useTheme();
	const customsFor = (side: ThemeSide) =>
		[...systemThemes, ...customThemes].filter((t) => t.mode === side);
	const navigate = useNavigate();
	const openAppearanceSettings = () => {
		handleOpenChange(false);
		navigate({ to: "/tabs/settings/appearance" });
	};
	const {
		fontSize,
		fontFamily,
		font,
		fontChoices,
		lineSpacing,
		letterSpacing,
		wordSpacing,
		paragraphSpacing,
		paginationStyle,
		columns,
		textWidth,
		isMotionReduced,
		isEinkMode,
		adjustFontSize,
		applySpacingPreset,
		setFontFamily,
		setPaginationStyle,
		setColumns,
		setTextWidth,
	} = useAppearanceSettings();
	const layoutLabel = `Layout${isEinkMode ? " · set by E-ink display" : ""}`;
	const layoutSwitch = (
		<SegmentedControl
			aria-label="Layout"
			value={paginationStyle}
			onValueChange={setPaginationStyle}
			options={LAYOUT_OPTIONS}
			disabled={isEinkMode}
		/>
	);
	const spacingPreset = spacingPresetOf({
		line: lineSpacing,
		letter: letterSpacing,
		word: wordSpacing,
		paragraph: paragraphSpacing,
	});

	return (
		<Popover open={open} onOpenChange={handleOpenChange}>
			<PopoverAnchor asChild>{anchor}</PopoverAnchor>
			<PopoverContent
				// Remounted when e-ink or OS reduce motion flips: a close racing the
				// switch leaves Radix waiting for an exit animation that is then
				// stripped, so the popover would stay on screen for good.
				key={`${isEinkMode}|${isMotionReduced}`}
				aria-label="Appearance"
				// A Layout pick rebuilds the book's view, which takes the focus for its keys:
				// that focus must not dismiss the popover mid-choice.
				onFocusOutside={(e) => {
					if ((e.target as Element | null)?.closest?.("[data-testid='reader-text']"))
						e.preventDefault();
				}}
				align="end"
				sideOffset={HEADER_MENU_OFFSET}
				// A small phone, landscape or a large app font can still outgrow it.
				className="appearance-popover-content max-h-[calc(var(--radix-popover-content-available-height)-var(--safe-bottom))] w-80 max-w-(--radix-popover-content-available-width) overflow-y-auto overscroll-contain p-0"
			>
				{subView === "layout" ? (
					<div className="flex flex-col gap-4 px-4 pt-2 pb-4" data-testid="appearance-layout">
						<div className="-ml-2">
							<SubViewTitle title="Layout" onBack={() => setSubView(null)} />
						</div>
						<div className="flex flex-col gap-2">
							<span className={GROUP_LABEL}>{layoutLabel}</span>
							{layoutSwitch}
						</div>
						<div className="flex flex-col gap-2">
							<span className={GROUP_LABEL}>Columns</span>
							{paginationStyle === "page" ? (
								<ColumnsControl value={columns} onChange={setColumns} />
							) : (
								<p className="text-muted-foreground text-sm" data-testid="appearance-columns-note">
									{SCROLL_COLUMNS_NOTE}
								</p>
							)}
						</div>
						<div className="flex flex-col gap-2">
							<span className={GROUP_LABEL}>Text width</span>
							<TextWidthControl value={textWidth} onChange={setTextWidth} />
						</div>
					</div>
				) : subView === "brightness" ? (
					<div className="flex flex-col gap-2 px-4 pt-2 pb-4" data-testid="appearance-brightness">
						<div className="-ml-2">
							<SubViewTitle title="Brightness while reading" onBack={() => setSubView(null)} />
						</div>
						<BrightnessControl labelClassName="text-sm" />
					</div>
				) : subView === "order" && pageOrder ? (
					<div className="flex flex-col gap-4 px-4 pt-2 pb-4" data-testid="appearance-page-order">
						<div className="-ml-2">
							<SubViewTitle title={pageOrder.label} onBack={() => setSubView("page")} />
						</div>
						{pageOrder.rows}
					</div>
				) : subView === "look" && pageLook ? (
					<div className="flex flex-col gap-4 px-4 pt-2 pb-4" data-testid="appearance-page-look">
						<div className="-ml-2">
							<SubViewTitle title={pageLook.label} onBack={() => setSubView("page")} />
						</div>
						{pageLook.rows}
					</div>
				) : subView === "page" ? (
					<div className="flex flex-col gap-4 px-4 pt-2" data-testid="appearance-page-options">
						<div className="-ml-2">
							<SubViewTitle title="More page options" onBack={() => setSubView(null)} />
						</div>
						{pageOrder && (
							<EntryRow entry={pageOrder} row="page-order" onClick={() => setSubView("order")} />
						)}
						{pageOptions}
						{pageLook && (
							<EntryRow entry={pageLook} row="page-look" onClick={() => setSubView("look")} />
						)}
						<MoreRow label="Reader settings" onClick={onOpenAllSettings} />
					</div>
				) : subView === "font" ? (
					<div className="flex flex-col gap-1 p-2" data-testid="appearance-fonts">
						<SubViewTitle title="Font" onBack={() => setPickingFont(false)} />
						{fontChoices.map((f) => (
							<div key={f.value} className="flex items-center gap-1">
								<button
									type="button"
									aria-pressed={f.value === fontFamily}
									aria-label={f.name}
									onClick={() => {
										setFontFamily(f.value);
										setPickingFont(false);
									}}
									className="flex min-h-11 min-w-0 flex-1 items-center justify-between gap-2 rounded-lg px-3 text-left text-base hover:bg-muted"
								>
									<span className="min-w-0 break-words" style={{ fontFamily: f.stack }}>
										{f.label}
									</span>
									{f.value === fontFamily && <Check className="size-4 shrink-0 text-primary" />}
								</button>
								{isCustomFontId(f.value) && <RemoveFontButton font={f} className="shrink-0" />}
							</div>
						))}
						<AddFontButton
							onAdded={() => setPickingFont(false)}
							className="flex min-h-11 items-center gap-2 rounded-lg px-3 text-left text-base text-foreground hover:bg-muted"
						>
							<AddFontLabel />
						</AddFontButton>
					</div>
				) : (
					<div className="flex flex-col gap-4 px-4 pt-3" data-testid="appearance-rows">
						<div className="flex flex-col gap-2" data-appearance-row="theme">
							<span className={GROUP_LABEL}>
								Theme · {isEinkMode ? "set by E-ink display" : "applies to the whole app"}
							</span>
							<ModeSwitch
								value={appearanceMode}
								onChange={setAppearanceMode}
								disabled={isEinkMode}
							/>
							<ThemeCards
								themes={themesFor(activeSide)}
								customs={customsFor(activeSide)}
								value={selectedTheme}
								onChange={setTheme}
								disabled={isEinkMode}
								compact
								minCells={Math.max(
									...(["light", "dark"] as const).map(
										(side) => themesFor(side).length + customsFor(side).length + 1,
									),
								)}
								trailing={
									<button
										type="button"
										onClick={openAppearanceSettings}
										className={themeCardActionClass(true)}
										data-testid="appearance-more-themes"
									>
										<span className="flex size-8 items-center justify-center">
											<Palette className="size-5 text-muted-foreground" />
										</span>
										<span
											className={cn(
												"max-w-full text-balance text-center font-medium text-foreground",
												COMPACT_LABEL,
											)}
										>
											More themes
										</span>
									</button>
								}
							/>
						</div>
						{IS_READER_WINDOW_SUPPORTED && !isEinkMode && (
							<button
								type="button"
								onClick={() => setSubView("brightness")}
								data-appearance-row="brightness"
								className="-mx-2 flex min-h-11 items-center justify-between gap-2 rounded-lg px-2 text-left text-sm hover:bg-muted"
							>
								<span className="flex-1">Brightness</span>
								<BrightnessSummary />
								<ChevronRight className="size-4 text-muted-foreground" />
							</button>
						)}
						{viewRow}
						{hasTextRows && (
							<>
								<div className="flex flex-col gap-2" data-appearance-row="text">
									<span className={GROUP_LABEL}>Font and text size</span>
									<div className="flex items-center gap-2">
										<button
											type="button"
											onClick={() => setPickingFont(true)}
											aria-label={`Font: ${font.name}`}
											className="flex min-h-11 min-w-0 flex-1 items-center justify-between gap-1 rounded-lg border border-border pr-1 pl-3 text-left hover:bg-muted"
										>
											<span
												className="min-w-0 break-words text-base"
												style={{ fontFamily: font.stack }}
											>
												{font.label}
											</span>
											<ChevronRight className="size-4 shrink-0 text-muted-foreground" />
										</button>
										<Stepper
											label="Text size"
											value={fontSize}
											valueClassName="min-w-10"
											canDecrement={fontSize > READER_FONT_SIZE.min}
											canIncrement={fontSize < READER_FONT_SIZE.max}
											onDecrement={() => adjustFontSize(-READER_FONT_SIZE.step)}
											onIncrement={() => adjustFontSize(READER_FONT_SIZE.step)}
										/>
									</div>
								</div>
								{!viewRow && (
									<div className="flex flex-col gap-2" data-appearance-row="spacing">
										<span className={GROUP_LABEL}>
											Spacing{spacingPreset ? "" : " · custom, set in Settings"}
										</span>
										<SegmentedControl<SpacingPreset>
											aria-label="Spacing"
											// No preset matches fine-tuned values, so none shows selected.
											value={spacingPreset ?? ("" as SpacingPreset)}
											onValueChange={applySpacingPreset}
											options={SPACING_OPTIONS}
										/>
									</div>
								)}
								{hasLayoutView ? (
									<button
										type="button"
										onClick={() => setSubView("layout")}
										data-appearance-row="layout"
										className="-mx-2 flex min-h-11 items-center justify-between gap-2 rounded-lg px-2 text-left text-sm hover:bg-muted"
									>
										<span className="flex-1">Layout</span>
										<span className="truncate text-muted-foreground">
											{layoutSummary(paginationStyle, columns, textWidth)}
										</span>
										<ChevronRight className="size-4 shrink-0 text-muted-foreground" />
									</button>
								) : (
									<div className="flex flex-col gap-2" data-appearance-row="layout">
										<span className={GROUP_LABEL}>{layoutLabel}</span>
										{layoutSwitch}
									</div>
								)}
							</>
						)}
						{pageOptions ? (
							<MoreRow label="More page options" onClick={() => setSubView("page")} />
						) : (
							<MoreRow label="More settings" onClick={onOpenAllSettings} />
						)}
					</div>
				)}
			</PopoverContent>
		</Popover>
	);
};

function SubViewTitle({ title, onBack }: { title: string; onBack: () => void }) {
	return (
		<div className="flex items-center gap-1">
			<IconButton aria-label="Back to appearance" onClick={onBack}>
				<ChevronLeft />
			</IconButton>
			<span className="font-semibold text-sm">{title}</span>
		</div>
	);
}

function EntryRow({ entry, row, onClick }: { entry: PageEntry; row: string; onClick: () => void }) {
	return (
		<button
			type="button"
			onClick={onClick}
			data-appearance-row={row}
			className="-mx-2 flex min-h-11 items-center justify-between gap-2 rounded-lg px-2 text-left text-sm hover:bg-muted"
		>
			<span className="flex-1">{entry.label}</span>
			<span className="truncate text-muted-foreground">{entry.summary}</span>
			<ChevronRight className="size-4 shrink-0 text-muted-foreground" />
		</button>
	);
}

function MoreRow({ label, onClick }: { label: string; onClick: () => void }) {
	return (
		<button
			type="button"
			onClick={onClick}
			data-appearance-row="more"
			className="-mx-4 flex min-h-12 items-center justify-between gap-2 border-border border-t px-4 text-left font-medium text-primary text-sm hover:bg-muted/60"
		>
			{label}
			<ChevronRight className="size-4" />
		</button>
	);
}

export default AppearancePopover;
