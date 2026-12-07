import { Button } from "@lesefluss/ui/button";
import { cn } from "@lesefluss/ui/utils";
import { Keyboard } from "lucide-react";
import { Fragment, useEffect, useState } from "react";
import { KeyCaps } from "@/components/command-palette";
import { LIST_ROW, LIST_ROW_LABEL, LIST_ROW_SUB } from "@/components/list-row";
import { toast } from "@/components/toast";
import type { HotkeyStatus } from "@/services/desktop";
import { acceleratorChips, acceleratorFromKeyChord } from "@/services/desktop/accelerator";
import { copyToClipboard } from "@/utils/clipboard";

function statusText(status: HotkeyStatus): { tone: "ok" | "warn" | "none"; text: string } {
	switch (status.state) {
		case "works":
			return { tone: "ok", text: "Works anywhere on this desktop" };
		case "unsupported":
			return {
				tone: "warn",
				text: "This desktop does not let apps set shortcuts. Add this line to your Hyprland config:",
			};
		case "taken":
			return {
				tone: "warn",
				text: status.bindLine
					? "Another app already uses this shortcut, or the desktop does not let apps set one. Pick another, or add a shortcut in your desktop's keyboard settings that runs:"
					: "Another app already uses this shortcut. Pick another.",
			};
		case "off":
			return status.bindLine
				? { tone: "none", text: "No shortcut. To add one, put this line in your Hyprland config:" }
				: { tone: "none", text: "No shortcut. Starting Lesefluss again shows the window." };
	}
}

function Keycaps({ accelerator }: { accelerator: string }) {
	const chips = acceleratorChips(accelerator);
	if (chips.length === 0) return null;
	return (
		<span>
			<span className="sr-only">{chips.join(" ")}</span>
			<span aria-hidden>
				<KeyCaps chips={chips} />
			</span>
		</span>
	);
}

/** Break opportunities after each "/", so a long path wraps between its folders, never mid-name. */
function withPathBreaks(line: string) {
	return line.split("/").map((part, i) => (
		// biome-ignore lint/suspicious/noArrayIndexKey: the parts of one fixed string, never reordered
		<Fragment key={i}>
			{i > 0 && "/"}
			{i > 0 && <wbr />}
			{part}
		</Fragment>
	));
}

function BindLine({ line }: { line: string }) {
	return (
		<div className="mt-2 flex items-center gap-2 rounded-lg border border-border bg-background py-1 pr-1 pl-3">
			<code className="min-w-0 flex-1 break-words font-mono text-foreground text-xs">
				{withPathBreaks(line)}
			</code>
			<Button
				variant="ghost"
				size="sm"
				onClick={async () => {
					if (await copyToClipboard(line)) toast.success("Copied");
					else toast.error("Couldn't copy the line");
				}}
			>
				Copy
			</Button>
		</div>
	);
}

/** The show-or-hide shortcut: keycaps, Change (records the next key chord) and its status. */
export function DesktopShortcutRow({
	accelerator,
	status,
	onChange,
}: {
	accelerator: string | undefined;
	status: HotkeyStatus | undefined;
	/** Rejects when Lesefluss may not take the shortcut. */
	onChange: (accelerator: string) => Promise<unknown>;
}) {
	const [isRecording, setIsRecording] = useState(false);

	useEffect(() => {
		if (!isRecording) return;
		const onKeyDown = (event: KeyboardEvent) => {
			event.preventDefault();
			event.stopPropagation();
			if (event.key === "Escape" && !event.ctrlKey && !event.altKey && !event.metaKey) {
				setIsRecording(false);
				return;
			}
			const next = acceleratorFromKeyChord(event);
			if (!next) return;
			setIsRecording(false);
			onChange(next).catch(() =>
				toast.error("Lesefluss can't use that shortcut. Try one with Ctrl or Alt and a letter."),
			);
		};
		// Capture, so the app's own shortcuts never see the keys being recorded.
		window.addEventListener("keydown", onKeyDown, true);
		return () => window.removeEventListener("keydown", onKeyDown, true);
	}, [isRecording, onChange]);

	const shown = status ? statusText(status) : null;
	return (
		<div className={cn(LIST_ROW, "flex-wrap items-start")}>
			<Keyboard className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
			<div className="flex min-w-0 flex-[1_1_12rem] flex-col">
				<span className={LIST_ROW_LABEL}>Show or hide Lesefluss</span>
				{isRecording ? (
					<span className={LIST_ROW_SUB} role="status">
						Press the new shortcut, or Esc to keep the old one.
					</span>
				) : (
					// Reserves the line while the status loads.
					<span className={cn(LIST_ROW_SUB, "min-h-4")} data-testid="hotkey-status">
						{shown && (
							<>
								{shown.tone !== "none" && (
									<span
										aria-hidden
										className={cn(
											"mr-2 inline-block size-2 rounded-full align-middle",
											shown.tone === "ok" ? "bg-success" : "bg-warning",
										)}
									/>
								)}
								{shown.text}
							</>
						)}
					</span>
				)}
				{!isRecording && status?.bindLine && <BindLine line={status.bindLine} />}
			</div>
			<div className="ml-auto flex items-center gap-2">
				{isRecording ? (
					<>
						<Button
							variant="ghost"
							size="sm"
							onClick={() => {
								setIsRecording(false);
								onChange("").catch(() => toast.error("Couldn't turn the shortcut off"));
							}}
						>
							No shortcut
						</Button>
						<Button variant="outline" size="sm" onClick={() => setIsRecording(false)}>
							Cancel
						</Button>
					</>
				) : (
					<>
						<Keycaps accelerator={accelerator ?? ""} />
						<Button
							variant="ghost"
							size="sm"
							disabled={accelerator === undefined}
							onClick={() => setIsRecording(true)}
						>
							Change
						</Button>
					</>
				)}
			</div>
		</div>
	);
}
