import {
	DEFAULT_SETTINGS,
	type PageTurnStyle,
	type ReaderOrientation,
	SETTING_CONSTRAINTS,
} from "@lesefluss/core";
import { SegmentedControl } from "@lesefluss/ui/segmented-control";
import { createFileRoute } from "@tanstack/react-router";
import { BookOpen } from "lucide-react";
import { PageHeader } from "@/components/app-shell/page-header";
import { ToggleRow } from "@/components/app-shell/toggle-row";
import { FontCards } from "@/components/appearance-pickers";
import { PageBody } from "@/components/page-body";
import {
	ColumnsControl,
	SCROLL_COLUMNS_NOTE,
	TextWidthControl,
	WRAPPING_SEGMENTS,
} from "@/components/reader-columns-pickers";
import { ModeCards, PAGINATION_STYLE_OPTIONS } from "@/components/rsvp-pickers";
import { ReaderInputSection } from "@/components/settings/reader-input-section";
import { SettingsRow } from "@/components/settings/settings-row";
import { SettingsSection } from "@/components/settings/settings-section";
import { StatusLineRows } from "@/components/settings/status-line-rows";
import { StepperRow } from "@/components/settings/stepper-row";
import { TextSpacingRows } from "@/components/settings/text-spacing-rows";
import {
	FONT_FAMILIES,
	hyphenates,
	PAGE_TURN_REDUCE_MOTION_HINT,
	useAppearanceSettings,
} from "@/hooks/use-appearance-settings";
import { BrightnessControl } from "@/pages/reader/brightness-control";
import { readerOrientationFor } from "@/pages/reader/use-reader-window";
import ReaderPreview from "@/pages/settings/reader-preview";
import {
	type BookFormatting,
	setBookFormatting,
	useBookFormatting,
} from "@/services/book-formatting";
import { queryHooks } from "@/services/db/hooks";
import { IS_READER_WINDOW_SUPPORTED } from "@/services/reader-window";
import { IS_VOLUME_KEYS_SUPPORTED } from "@/services/volume-keys";

const PAGE_TURN_STYLE_OPTIONS: { value: PageTurnStyle; label: string }[] = [
	{ value: "slide", label: "Slide" },
	{ value: "page", label: "Page" },
];

export const Route = createFileRoute("/tabs/settings/reader")({
	component: ReaderSettings,
});

const { READER_FONT_SIZE, READER_LINE_SPACING, READER_MARGIN, READER_RULER_LINES } =
	SETTING_CONSTRAINTS;

function ReaderSettings() {
	const {
		fontSize,
		fontFamily,
		fontChoices,
		isBold,
		textAlign,
		hyphenation,
		readingRuler,
		lineSpacing,
		margin,
		paginationStyle,
		columns,
		textWidth,
		showReadingTime,
		showLiveWpm,
		showActiveWordUnderline,
		showGlossaryUnderline,
		pageTurnAnimation,
		pageTurnAnimationOffBy,
		pageTurnStyle,
		setPageTurnStyle,
		isEinkMode,
		volumeKeys,
		adjustFontSize,
		adjustLineSpacing,
		adjustMargin,
		setFontFamily,
		setBold,
		setTextAlign,
		setHyphenation,
		setReadingRuler,
		setReadingRulerLines,
		setPaginationStyle,
		setColumns,
		setTextWidth,
		setShowReadingTime,
		setShowLiveWpm,
		setShowActiveWordUnderline,
		setShowGlossaryUnderline,
		setPageTurnAnimation,
		setVolumeKeyPageTurn,
		setVolumeKeyInvert,
	} = useAppearanceSettings();

	return (
		<div className="bg-background">
			<PageHeader width="text" title="Reader" icon={BookOpen} />
			<PageBody width="text">
				<ReaderPreview />

				<SettingsSection title="Text">
					<SettingsRow stacked>
						<FontCards
							value={fontFamily}
							onChange={setFontFamily}
							fonts={fontChoices}
							canAdd
							canRemove
						/>
						{fontChoices.length > FONT_FAMILIES.length && (
							<span className="text-muted-foreground text-xs">
								Added fonts stay on this device.
							</span>
						)}
					</SettingsRow>
					<ToggleRow
						id="reader-bold"
						title="Bold text"
						checked={isBold}
						onCheckedChange={setBold}
					/>
					<ToggleRow
						id="reader-justify"
						title="Justify text"
						subtitle="Straight edges on both sides."
						checked={textAlign === "justify"}
						onCheckedChange={(on) => setTextAlign(on ? "justify" : "left")}
					/>
					<ToggleRow
						id="reader-hyphenation"
						title="Hyphenate"
						subtitle="Breaks long words at the end of a line."
						checked={hyphenates(hyphenation, textAlign === "justify")}
						onCheckedChange={setHyphenation}
					/>
					<BookFormattingRow />
					<StepperRow
						label="Text size"
						value={fontSize}
						display={String(fontSize)}
						min={READER_FONT_SIZE.min}
						max={READER_FONT_SIZE.max}
						step={READER_FONT_SIZE.step}
						onChange={(v) => adjustFontSize(v - fontSize)}
					/>
					<StepperRow
						label="Line spacing"
						value={lineSpacing}
						display={lineSpacing.toFixed(1)}
						min={READER_LINE_SPACING.min}
						max={READER_LINE_SPACING.max}
						step={READER_LINE_SPACING.step}
						onChange={(v) => adjustLineSpacing(v - lineSpacing)}
					/>
					<TextSpacingRows />
					<StepperRow
						label="Margins"
						value={margin}
						display={`${margin}px`}
						min={READER_MARGIN.min}
						max={READER_MARGIN.max}
						step={READER_MARGIN.step}
						onChange={(v) => adjustMargin(v - margin)}
					/>
					<ToggleRow
						id="reading-ruler"
						title="Reading ruler"
						subtitle="Marks the line you are on and dims the rest. Follows read aloud."
						checked={readingRuler.isOn}
						onCheckedChange={setReadingRuler}
					/>
					{readingRuler.isOn && (
						<StepperRow
							label="Ruler lines"
							value={readingRuler.lines}
							display={String(readingRuler.lines)}
							min={READER_RULER_LINES.min}
							max={READER_RULER_LINES.max}
							step={READER_RULER_LINES.step}
							onChange={setReadingRulerLines}
						/>
					)}
				</SettingsSection>

				<SettingsSection title="Layout" hint={isEinkMode ? "(set by E-ink display)" : undefined}>
					<SettingsRow stacked>
						<ModeCards
							options={PAGINATION_STYLE_OPTIONS}
							value={paginationStyle}
							onChange={setPaginationStyle}
							disabled={isEinkMode}
						/>
					</SettingsRow>
					<SettingsRow stacked className="gap-2">
						<div className="flex flex-col">
							<span className="text-foreground text-sm">Columns</span>
							<span className="text-muted-foreground text-xs">
								{paginationStyle === "scroll"
									? `${SCROLL_COLUMNS_NOTE}. On this device, on wide screens.`
									: "Auto fits as many as the window holds. On this device, on wide screens."}
							</span>
						</div>
						<ColumnsControl value={columns} onChange={setColumns} />
					</SettingsRow>
					<SettingsRow stacked className="gap-2">
						<div className="flex flex-col">
							<span className="text-foreground text-sm">Text width</span>
							<span className="text-muted-foreground text-xs">
								The longest line. On this device, on wide screens.
							</span>
						</div>
						<TextWidthControl value={textWidth} onChange={setTextWidth} />
					</SettingsRow>
					<ToggleRow
						id="page-turn-animation"
						title="Animate page turns"
						subtitle={
							pageTurnAnimationOffBy === "reduce-motion"
								? PAGE_TURN_REDUCE_MOTION_HINT
								: "Slide between pages in page mode. On this device only."
						}
						checked={pageTurnAnimation}
						disabled={pageTurnAnimationOffBy !== null}
						onCheckedChange={setPageTurnAnimation}
					/>
					<SettingsRow stacked className="gap-2">
						<div className="flex flex-col">
							<span className="text-foreground text-sm">Page turn</span>
							<span className="text-muted-foreground text-xs">
								How a page you drag moves. Slide moves both pages together; Page lays it over the
								next one, like a book. On this device only.
							</span>
						</div>
						<SegmentedControl
							aria-label="Page turn"
							value={pageTurnStyle}
							onValueChange={setPageTurnStyle}
							options={PAGE_TURN_STYLE_OPTIONS}
							disabled={!pageTurnAnimation}
						/>
					</SettingsRow>
				</SettingsSection>

				<SettingsSection title="While reading">
					<ToggleRow
						id="show-reading-time"
						title="Show time remaining"
						checked={showReadingTime}
						onCheckedChange={setShowReadingTime}
					/>
					<ToggleRow
						id="show-live-wpm"
						title="Show live speed"
						subtitle="Words per minute of this sitting, in scroll and page mode."
						checked={showLiveWpm}
						onCheckedChange={setShowLiveWpm}
					/>
					<StatusLineRows />
					<ToggleRow
						id="show-active-word"
						title="Underline active word"
						checked={showActiveWordUnderline}
						onCheckedChange={setShowActiveWordUnderline}
					/>
					<ToggleRow
						id="show-glossary-underline"
						title="Highlight glossary terms"
						checked={showGlossaryUnderline}
						onCheckedChange={setShowGlossaryUnderline}
					/>
				</SettingsSection>

				<ScreenSection />

				<ReaderInputSection />

				{IS_VOLUME_KEYS_SUPPORTED && (
					<SettingsSection title="Hardware buttons">
						<ToggleRow
							id="volume-key-page-turn"
							title="Turn pages with volume buttons"
							subtitle="Volume down goes forward. In RSVP they change speed. On this device only."
							checked={volumeKeys.enabled}
							onCheckedChange={setVolumeKeyPageTurn}
						/>
						<ToggleRow
							id="volume-key-invert"
							title="Swap page direction"
							subtitle="Volume up goes forward instead."
							checked={volumeKeys.invert}
							disabled={!volumeKeys.enabled}
							onCheckedChange={setVolumeKeyInvert}
						/>
					</SettingsSection>
				)}
			</PageBody>
		</div>
	);
}

const ORIENTATION_OPTIONS: { value: ReaderOrientation; label: string }[] = [
	{ value: "auto", label: "Auto" },
	{ value: "portrait", label: "Portrait" },
	{ value: "landscape", label: "Landscape" },
];

/** On this device only: they are about this screen, not the book. */
function ScreenSection() {
	const { data: settings } = queryHooks.useSettings();
	const { mutate: save } = queryHooks.useSaveSettings();
	return (
		<SettingsSection title="Screen">
			<ToggleRow
				id="reader-keep-screen-on"
				title="Keep screen on"
				subtitle="The screen stays awake while a book is open. On this device only."
				checked={settings?.readerKeepScreenOn ?? DEFAULT_SETTINGS.READER_KEEP_SCREEN_ON}
				onCheckedChange={(on) => save({ readerKeepScreenOn: on })}
			/>
			{IS_READER_WINDOW_SUPPORTED && (
				<>
					<ToggleRow
						id="reader-fullscreen"
						title="Fullscreen"
						subtitle="Hides the status and navigation bars while reading. Swipe from an edge to see them."
						checked={settings?.readerFullscreen ?? DEFAULT_SETTINGS.READER_FULLSCREEN}
						onCheckedChange={(on) => save({ readerFullscreen: on })}
					/>
					<SettingsRow stacked className="gap-2">
						<div className="flex flex-col">
							<span className="text-foreground text-sm">Orientation</span>
							<span className="text-muted-foreground text-xs">
								While a book is open. Auto follows the phone.
							</span>
						</div>
						<SegmentedControl
							aria-label="Orientation"
							value={readerOrientationFor(settings?.readerOrientation)}
							onValueChange={(orientation) => save({ readerOrientation: orientation })}
							options={ORIENTATION_OPTIONS}
						/>
					</SettingsRow>
					{!settings?.einkMode && (
						<SettingsRow stacked className="gap-1">
							<span className="text-foreground text-sm">Brightness while reading</span>
							<BrightnessControl labelClassName="text-foreground text-sm" livePreview={false} />
						</SettingsRow>
					)}
				</>
			)}
		</SettingsSection>
	);
}

const BOOK_FORMATTING_OPTIONS: { value: BookFormatting; label: string }[] = [
	{ value: "full", label: "Full" },
	{ value: "reduced", label: "Reduced" },
	{ value: "off", label: "Off" },
];

function BookFormattingRow() {
	const formatting = useBookFormatting();
	return (
		<SettingsRow stacked className="gap-2">
			<div className="flex flex-col">
				<span className="text-foreground text-sm">Book formatting</span>
				<span className="text-muted-foreground text-xs">
					The book's own alignment, indents and styles. Your font and size always stay. On this
					device only.
				</span>
			</div>
			<SegmentedControl
				aria-label="Book formatting"
				value={formatting}
				onValueChange={setBookFormatting}
				options={BOOK_FORMATTING_OPTIONS}
				{...WRAPPING_SEGMENTS}
			/>
		</SettingsRow>
	);
}
