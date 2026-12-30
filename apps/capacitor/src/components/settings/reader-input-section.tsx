import { SETTING_CONSTRAINTS, type TapZonePreset } from "@lesefluss/core";
import { SegmentedControl } from "@lesefluss/ui/segmented-control";
import { WRAPPING_SEGMENTS } from "@/components/reader-columns-pickers";
import { useReaderInputSettings } from "@/hooks/use-reader-input-settings";
import { SettingsRow } from "./settings-row";
import { SettingsSection } from "./settings-section";
import { StepperRow } from "./stepper-row";

const TAP_ZONE_OPTIONS: { value: TapZonePreset; label: string; hint: string }[] = [
	{ value: "default", label: "Default", hint: "The right side goes forward, the left back." },
	{ value: "swapped", label: "Swapped", hint: "The left side goes forward, the right back." },
	{ value: "forward", label: "Forward", hint: "Both sides go forward; swipe to go back." },
];

const { min, max, step } = SETTING_CONSTRAINTS.AUTO_SCROLL_SPEED;

/** How taps turn pages and how fast auto-scroll runs; on this device only. */
export function ReaderInputSection() {
	const { tapZones, setTapZones, autoScrollSpeed, setAutoScrollSpeed, isEinkMode } =
		useReaderInputSettings();
	const hint = TAP_ZONE_OPTIONS.find((option) => option.value === tapZones)?.hint;
	return (
		<SettingsSection title={isEinkMode ? "Taps" : "Taps and scrolling"}>
			<SettingsRow stacked className="gap-2">
				<div className="flex flex-col">
					<span className="text-foreground text-sm">Tap zones</span>
					<span className="text-muted-foreground text-xs">
						{hint} The middle shows the bars. For page mode, PDFs and comics, on this device.
					</span>
				</div>
				<SegmentedControl
					aria-label="Tap zones"
					value={tapZones}
					onValueChange={setTapZones}
					options={TAP_ZONE_OPTIONS}
					{...WRAPPING_SEGMENTS}
				/>
			</SettingsRow>
			{/* E-ink reads in pages only, so there is no scroll mode to run. */}
			{!isEinkMode && (
				<StepperRow
					label="Auto-scroll speed"
					hint="Start it from ⋯ in scroll mode. On this device only."
					value={autoScrollSpeed}
					display={`${autoScrollSpeed} lines/min`}
					min={min}
					max={max}
					step={step}
					onChange={setAutoScrollSpeed}
				/>
			)}
		</SettingsSection>
	);
}
