import { DEFAULT_SETTINGS, SETTING_CONSTRAINTS } from "@lesefluss/core";
import { Slider } from "@lesefluss/ui/slider";
import { Switch } from "@lesefluss/ui/switch";
import { Sun } from "lucide-react";
import { useId, useState } from "react";
import { queryHooks } from "../../services/db/hooks";
import { setWindowBrightness, windowBrightnessFor } from "../../services/reader-window";

const { READER_BRIGHTNESS } = SETTING_CONSTRAINTS;

/**
 * The reader's own screen brightness, saved when the thumb is let go, so a
 * drag is one write. In the reader the screen follows the thumb at once;
 * elsewhere only the reader resets it, so `livePreview` is off there.
 */
export function BrightnessControl({
	labelClassName,
	livePreview = true,
}: {
	labelClassName: string;
	livePreview?: boolean;
}) {
	const { data: settings } = queryHooks.useSettings();
	const { mutate: save } = queryHooks.useSaveSettings();
	const [dragged, setDragged] = useState<number | null>(null);
	const switchId = useId();
	const isSystem = settings?.readerSystemBrightness ?? DEFAULT_SETTINGS.READER_SYSTEM_BRIGHTNESS;
	const stored = settings?.readerBrightness ?? DEFAULT_SETTINGS.READER_BRIGHTNESS;
	const percent = dragged ?? stored;

	const preview = (next: number) => {
		setDragged(next);
		if (!livePreview) return;
		setWindowBrightness(
			windowBrightnessFor({ readerSystemBrightness: false, readerBrightness: next }, false),
		);
	};
	// The dragged value stays shown: the saved one arrives a moment later and would make the thumb jump back.
	const commit = (next: number) => {
		save({ readerBrightness: next, readerSystemBrightness: false });
	};

	return (
		<div className="flex flex-col gap-2" data-testid="brightness-control">
			<label htmlFor={switchId} className="flex min-h-11 cursor-pointer items-center gap-2">
				<span className={`${labelClassName} flex-1`}>Use system brightness</span>
				<Switch
					id={switchId}
					checked={isSystem}
					onCheckedChange={(on) => save({ readerSystemBrightness: on })}
					aria-label="Use system brightness"
				/>
			</label>
			<div className="flex min-h-11 items-center gap-3">
				<Sun className="size-4 shrink-0 text-muted-foreground" aria-hidden />
				<Slider
					min={READER_BRIGHTNESS.min}
					max={READER_BRIGHTNESS.max}
					step={READER_BRIGHTNESS.step}
					value={[percent]}
					onValueChange={([next]) => next !== undefined && preview(next)}
					onValueCommit={([next]) => next !== undefined && commit(next)}
					className={isSystem ? "opacity-60" : undefined}
					thumbProps={{ "aria-label": "Brightness", "aria-valuetext": `${percent}%` }}
				/>
			</div>
		</div>
	);
}

export function BrightnessSummary() {
	const { data: settings } = queryHooks.useSettings();
	const isSystem = settings?.readerSystemBrightness ?? DEFAULT_SETTINGS.READER_SYSTEM_BRIGHTNESS;
	return (
		<span className="text-muted-foreground tabular-nums">
			{isSystem ? "System" : `${settings?.readerBrightness ?? DEFAULT_SETTINGS.READER_BRIGHTNESS}%`}
		</span>
	);
}
