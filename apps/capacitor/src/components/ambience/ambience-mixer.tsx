import type { AmbienceLayerId, AmbienceMix } from "@lesefluss/core";
import { Button } from "@lesefluss/ui/button";
import { FilterChip } from "@lesefluss/ui/filter-chip";
import { IconButton } from "@lesefluss/ui/icon-button";
import { Slider } from "@lesefluss/ui/slider";
import { cn } from "@lesefluss/ui/utils";
import { CircleAlert, Loader2, Plus, X } from "lucide-react";
import { type ReactNode, useId } from "react";
import { isNoise, MAX_RECORDED_LAYERS } from "@/services/ambience/plan";
import { formatPercent } from "@/utils/format-percent";
import { SECTION_TITLE } from "../section-header";
import { SavedMixChip, useSavedMixActions } from "./saved-mixes";
import { isSameLayers, SOUND_GROUPS, SOUND_LOOKS, STARTER_MIXES } from "./sounds";
import type { LoadError, AmbienceMixer as Mixer } from "./use-ambience-mix";
import { useSteadyChips } from "./use-steady-chips";

const VOLUME_STEP = 5;
const OFF = "opacity-50";

function VolumeSlider({
	label,
	volume,
	onDrag,
	onRelease,
}: {
	label: string;
	volume: number;
	onDrag: (volume: number) => void;
	onRelease: (volume: number) => void;
}) {
	const percent = Math.round(volume * 100);
	return (
		<Slider
			// The sheet must not take a drag on the slider for a swipe that closes it.
			data-vaul-no-drag
			min={0}
			max={100}
			step={VOLUME_STEP}
			value={[percent]}
			onValueChange={([next = percent]) => onDrag(next / 100)}
			onValueCommit={([next = percent]) => onRelease(next / 100)}
			thumbProps={{ "aria-label": label, "aria-valuetext": formatPercent(percent) }}
		/>
	);
}

function MixerSection({
	title,
	aside,
	isOff,
	children,
}: {
	title: string;
	aside?: ReactNode;
	isOff: boolean;
	children: ReactNode;
}) {
	const titleId = useId();
	return (
		<section
			aria-labelledby={titleId}
			inert={isOff}
			className={cn("flex flex-col gap-2 transition-opacity", isOff && OFF)}
		>
			<div className="flex items-baseline justify-between gap-3">
				<h3 id={titleId} className={SECTION_TITLE}>
					{title}
				</h3>
				{aside}
			</div>
			{children}
		</section>
	);
}

/** The row goes with its button, so focus moves on first: to a neighbour's, or the sound's chip. */
function focusAfterRow(button: HTMLElement, id: AmbienceLayerId) {
	const row = button.closest("li");
	const neighbour = row?.nextElementSibling ?? row?.previousElementSibling;
	const next =
		neighbour?.querySelector("button") ??
		button.closest("[data-mixer]")?.querySelector<HTMLElement>(`[data-sound="${id}"]`);
	next?.focus({ preventScroll: true });
}

const ROW_ERRORS: Record<LoadError, string> = {
	"needs-connection": "Needs a connection",
	failed: "Couldn't load",
};

function SoundRow({
	id,
	volume,
	mixer,
	onRemove,
}: {
	id: AmbienceLayerId;
	volume: number;
	mixer: Mixer;
	onRemove: () => void;
}) {
	const { name, icon: Icon } = SOUND_LOOKS[id];
	const error = mixer.errorOf(id);
	return (
		<li className="flex min-h-11 items-center gap-3">
			{error ? (
				<CircleAlert className="size-5 shrink-0 text-warning" />
			) : (
				<Icon className="size-5 shrink-0 text-muted-foreground" />
			)}
			<div className="flex min-w-0 flex-1 flex-col gap-1 sm:flex-row sm:items-center sm:gap-3">
				<div className="flex items-baseline gap-2 sm:w-28 sm:shrink-0 sm:flex-col sm:gap-0">
					<span className="shrink-0 text-sm">{name}</span>
					{error && <span className="truncate text-warning text-xs">{ROW_ERRORS[error]}</span>}
				</div>
				<div className="flex h-5 flex-1 items-center">
					<VolumeSlider
						label={`${name} volume`}
						volume={volume}
						onDrag={(next) => mixer.previewLayer(id, next)}
						onRelease={(next) => mixer.saveLayer(id, next)}
					/>
				</div>
			</div>
			<span className="w-10 shrink-0 text-right text-muted-foreground text-xs tabular-nums">
				{formatPercent(volume * 100)}
			</span>
			<IconButton
				className="-mr-3 shrink-0 text-muted-foreground"
				aria-label={`Turn off ${name}`}
				title={`Turn off ${name}`}
				onClick={(e) => {
					focusAfterRow(e.currentTarget, id);
					onRemove();
				}}
			>
				<X />
			</IconButton>
		</li>
	);
}

function SoundChip({
	id,
	noteId,
	mixer,
	onTap,
}: {
	id: AmbienceLayerId;
	noteId: string;
	mixer: Mixer;
	onTap: () => void;
}) {
	const { name, chipName, icon: Icon } = SOUND_LOOKS[id];
	const isSelected = mixer.mix.layers[id] !== undefined;
	const isLoading = mixer.isLoading(id);
	const error = mixer.errorOf(id);
	const isCapped = !isSelected && mixer.isFull && !isNoise(id);
	return (
		<FilterChip
			data-sound={id}
			selected={isSelected}
			disabled={isCapped}
			aria-busy={isLoading || undefined}
			aria-describedby={error || isCapped ? noteId : undefined}
			className={cn("min-w-0 justify-center gap-1 px-1", error && "text-warning")}
			onClick={onTap}
		>
			{isLoading ? <Loader2 className="animate-spin" /> : error ? <CircleAlert /> : <Icon />}
			<span className="truncate">{chipName ?? name}</span>
		</FilterChip>
	);
}

function errorText(name: string, error: LoadError, isInMix: boolean): string {
	if (error === "needs-connection") return `${name} needs a connection the first time.`;
	return isInMix ? `${name} couldn't load.` : `${name} couldn't load. Tap it to try again.`;
}

function noteOf(mixer: Mixer): string | null {
	if (!mixer.isOn) return null;
	const notes: string[] = [];
	if (mixer.isFull)
		notes.push("Your mix is full. Turn one off to add another; noise can always be added.");
	for (const id of [...mixer.tapped, ...SOUND_GROUPS.flatMap((group) => group.ids)]) {
		const error = mixer.errorOf(id);
		const isInMix = mixer.mix.layers[id] !== undefined;
		// Under read-aloud nothing is loaded, so a sound out of the mix cannot be tried again.
		if (!error || (mixer.isVoiceOn && !isInMix)) continue;
		notes.push(errorText(SOUND_LOOKS[id].name, error, isInMix));
		break;
	}
	return notes.join(" ") || null;
}

/** Volume, mixes and sounds: the same in the reader's sheet and in Settings. */
export function AmbienceMixer({ mixer }: { mixer: Mixer }) {
	const noteId = useId();
	const { mix, layers } = mixer;
	const note = noteOf(mixer);
	const isOff = !mixer.isOn;
	const saved = useSavedMixActions(mixer);
	const steady = useSteadyChips();
	const applyMix = (next: AmbienceMix) => {
		steady.release();
		mixer.applyMix(next);
	};
	const count = `${mixer.recordedCount} of ${MAX_RECORDED_LAYERS}${mixer.hasNoise ? " + noise" : ""}`;
	const isPaused = mixer.isOn && mixer.isVoiceOn && layers.length > 0;
	return (
		<div
			ref={steady.mixerRef}
			data-mixer
			className={cn(
				// The browser's own scroll anchoring would move what useSteadyChips holds.
				"relative flex flex-col gap-6 bg-inherit px-4 pb-2 [overflow-anchor:none]",
				// Saved mixes add rows to the wrapping row, which would move everything below it.
				saved.isPending && "invisible",
			)}
		>
			{saved.isPending && (
				<Loader2
					role="status"
					aria-label="Loading"
					className="visible absolute inset-x-0 top-16 mx-auto size-6 animate-spin text-muted-foreground"
				/>
			)}
			<div
				inert={isOff}
				className={cn(
					"flex min-h-11 items-center gap-3 border-border border-b pb-3 transition-opacity",
					isOff && OFF,
				)}
			>
				<span className="shrink-0 text-sm">Volume</span>
				<VolumeSlider
					label="Volume"
					volume={mix.master}
					onDrag={mixer.previewMaster}
					onRelease={mixer.saveMaster}
				/>
				<span className="w-10 shrink-0 text-right text-muted-foreground text-xs tabular-nums">
					{formatPercent(mix.master * 100)}
				</span>
			</div>

			<MixerSection
				title="Mixes"
				isOff={isOff}
				aside={
					<Button
						variant="ghost"
						size="sm"
						className="-my-2 -mr-3"
						disabled={!saved.canSave}
						onClick={saved.startSaving}
					>
						<Plus />
						Save mix
					</Button>
				}
			>
				<div className="-mx-4 flex pointer-fine:flex-wrap gap-2 overflow-x-auto px-4">
					{STARTER_MIXES.map((starter) => (
						<FilterChip
							key={starter.name}
							selected={isSameLayers(mix.layers, starter.layers)}
							onClick={() => applyMix({ ...mix, layers: starter.layers })}
						>
							{starter.name}
						</FilterChip>
					))}
					{saved.savedMixes.map((own) => (
						<SavedMixChip
							key={own.id}
							saved={own}
							current={mix}
							onApply={() => applyMix(own.mix)}
							actions={saved}
						/>
					))}
				</div>
			</MixerSection>

			<MixerSection
				title="In your mix"
				// Its line about turning sound on stays readable.
				isOff={isOff && layers.length > 0}
				aside={
					<span className="text-muted-foreground text-xs tabular-nums">
						{isPaused ? `${count} · Paused for read-aloud` : count}
					</span>
				}
			>
				<div ref={steady.listRef}>
					{layers.length > 0 ? (
						<ul className="m-0 flex list-none flex-col p-0">
							{layers.map(({ id, volume }) => (
								<SoundRow
									key={id}
									id={id}
									volume={volume}
									mixer={mixer}
									onRemove={() => {
										steady.release();
										mixer.toggleLayer(id);
									}}
								/>
							))}
						</ul>
					) : (
						<p className="m-0 flex min-h-11 items-center text-muted-foreground text-sm">
							{isOff
								? "Turn on ambient sound to pick a mix or a sound."
								: "Your mix is empty. Pick a mix or a sound below."}
						</p>
					)}
				</div>
			</MixerSection>

			{SOUND_GROUPS.map((group) => (
				<MixerSection key={group.title} title={group.title} isOff={isOff}>
					<div className="grid grid-cols-[repeat(auto-fill,minmax(max(6.75rem,22%),1fr))] gap-2">
						{group.ids.map((id) => (
							<SoundChip
								key={id}
								id={id}
								noteId={noteId}
								mixer={mixer}
								onTap={() => {
									steady.hold();
									mixer.toggleLayer(id);
								}}
							/>
						))}
					</div>
				</MixerSection>
			))}

			<p
				id={noteId}
				role="status"
				className={cn(
					"-mx-4 my-0 min-h-12 bg-inherit px-4 py-2 text-muted-foreground text-xs",
					// In sight beside the chip it is about, however far the list is scrolled.
					// It may come up over the chip just tapped, whose next tap must still reach it.
					note && "pointer-events-none sticky bottom-0 border-border border-t",
				)}
			>
				{note}
			</p>
			{saved.dialog}
		</div>
	);
}
