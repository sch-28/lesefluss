import { Button } from "@lesefluss/ui/button";
import { Progress } from "@lesefluss/ui/progress";
import { cn } from "@lesefluss/ui/utils";
import { Download, SkipForward } from "lucide-react";
import {
	type ComponentProps,
	type ReactNode,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { useKeepFocus } from "@/hooks/use-keep-focus";
import { ambience } from "@/services/ambience/ambience";
import {
	cancelMusicDownload,
	checkMusic,
	isMusicSupported,
	type MusicState,
	musicOutcome,
	startMusicDownload,
	useMusicState,
} from "@/services/ambience/music";
import type { PianoPiece } from "@/services/ambience/pieces";
import { formatBytes } from "@/utils/format-bytes";
import { MixerSection } from "./mixer-section";
import { type MusicAction, type MusicAside, musicView } from "./music-view";
import { SOUND_LOOKS } from "./sounds";

const RETRY_NAME = "Try the piano download again";

/** A button of the line; `onLeave` runs when it goes while it has the focus. */
function LineButton({
	onLeave,
	...props
}: ComponentProps<typeof Button> & { onLeave: () => void }) {
	const button = useRef<HTMLButtonElement>(null);
	const leave = useRef(onLeave);
	leave.current = onLeave;
	useLayoutEffect(() => {
		const el = button.current;
		return () => {
			if (el && document.activeElement === el) leave.current();
		};
	}, []);
	return <Button ref={button} size="sm" {...props} />;
}

function Aside({ aside, onLeave }: { aside: MusicAside; onLeave: () => void }) {
	const place = "-my-2 -mr-3";
	if (aside.kind === "run") {
		return (
			<span className="flex items-center gap-2 text-muted-foreground text-xs tabular-nums">
				{aside.amount}
				<LineButton
					key="cancel"
					variant="ghost"
					className={cn(place, "text-foreground")}
					aria-label="Cancel the piano download"
					disabled={aside.isCancelling}
					onLeave={onLeave}
					onClick={() => {
						// Disabled from here on, it loses the focus before it goes.
						onLeave();
						cancelMusicDownload();
					}}
				>
					Cancel
				</LineButton>
			</span>
		);
	}
	return (
		<LineButton
			key="rest"
			variant="ghost"
			className={cn(place, "tabular-nums")}
			aria-label={aside.kind === "retry" ? RETRY_NAME : undefined}
			onLeave={onLeave}
			onClick={() => void startMusicDownload()}
		>
			{aside.kind === "retry" ? (
				"Try again"
			) : (
				<>
					<Download />
					Download the rest · {formatBytes(aside.bytes)}
				</>
			)}
		</LineButton>
	);
}

function Action({
	action,
	onLeave,
	onDownload,
}: {
	action: MusicAction;
	onLeave: () => void;
	onDownload: () => void;
}) {
	if (action.kind === "skip") {
		return (
			<LineButton
				key="skip"
				variant="outline"
				aria-label="Skip this piece"
				disabled={action.isDisabled}
				onLeave={onLeave}
				onClick={() => ambience.skip()}
			>
				<SkipForward />
				Skip
			</LineButton>
		);
	}
	const isRetry = action.kind === "retry";
	return (
		<LineButton
			key="download"
			variant="outline"
			className="tabular-nums"
			aria-label={isRetry ? RETRY_NAME : `Download piano pieces, ${formatBytes(action.bytes)}`}
			disabled={!isRetry && action.isDisabled}
			onLeave={onLeave}
			onClick={onDownload}
		>
			{isRetry ? (
				"Try again"
			) : (
				<>
					<Download />
					Download {formatBytes(action.bytes)}
				</>
			)}
		</LineButton>
	);
}

/** Speaks a download's start and end, not its progress. */
function useAnnouncement({ run, error }: MusicState): string {
	const [text, setText] = useState("");
	const before = useRef(run);
	useEffect(() => {
		const last = before.current;
		before.current = run;
		if (run && !last) setText("Downloading piano pieces");
		else if (last && !run) setText(last.isCancelling ? "" : musicOutcome(error));
	}, [run, error]);
	return text;
}

/**
 * The Music group: piano's download, chip and piece in one line of fixed height. Mounted also
 * while it shows nothing, so a download that ends under an open mixer needs no toast.
 */
export function MusicLine({
	chip,
	playing,
	onDownload,
}: {
	chip: ReactNode;
	playing: PianoPiece | null;
	/** Before a download that is to be heard starts. */
	onDownload: () => void;
}) {
	const music = useMusicState();
	const announcement = useAnnouncement(music);
	const view = musicView(music, isMusicSupported(), playing);
	const focus = useKeepFocus<HTMLElement>(`${view?.aside?.kind}:${view?.action?.kind}`);
	useEffect(() => void checkMusic(), []);
	if (!view) return null;
	const { icon: Icon, name } = SOUND_LOOKS.piano;
	const { aside, action, reason, progress } = view;
	const hasSecondRow = progress !== null || reason !== null;
	return (
		<MixerSection
			ref={focus.box}
			title="Music"
			className="h-6 items-center"
			aside={aside && <Aside aside={aside} onLeave={focus.arm} />}
		>
			<div data-music className="flex h-11 items-center gap-3">
				{view.hasChip ? chip : <Icon className="size-5 shrink-0 text-muted-foreground" />}
				<div
					className={cn(
						"flex min-w-0 flex-1 flex-col justify-center",
						progress !== null && "gap-1",
					)}
				>
					{!view.hasChip && <span className="text-sm">{name}</span>}
					{(view.hasChip || !hasSecondRow) && (
						<span
							className={cn(
								"text-muted-foreground text-xs",
								hasSecondRow ? "truncate" : "line-clamp-2",
							)}
						>
							{view.title}
						</span>
					)}
					{progress !== null && <Progress value={progress} aria-label="Piano pieces, download" />}
					{reason && <span className="truncate text-warning text-xs">{reason}</span>}
				</div>
				{action && (
					<Action
						action={action}
						onLeave={focus.arm}
						onDownload={() => {
							onDownload();
							void startMusicDownload();
						}}
					/>
				)}
			</div>
			<p role="status" className="sr-only">
				{announcement}
			</p>
		</MixerSection>
	);
}
