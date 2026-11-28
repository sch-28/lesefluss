import { cn } from "@lesefluss/ui/utils";
import { Copy, Minus, Square, X } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { getDesktopBridge, type WindowFrame } from "@/services/desktop";

type CustomFrame = Extract<WindowFrame, { frame: "custom" }>;

/** Windows draws its own three buttons over this corner (titleBarOverlay). */
const NATIVE_CONTROLS_WIDTH = "w-[138px]";

/** Minimise, maximise and close for the frameless desktop window; Hyprland gets close only. */
export function WindowControls({ frame, className }: { frame: CustomFrame; className?: string }) {
	const controls = getDesktopBridge()?.window;
	const [isMaximized, setIsMaximized] = useState(false);

	useEffect(() => {
		if (!controls || frame.controls !== "all") return;
		let isActive = true;
		// An event during the first read wins over that read's older answer.
		let hasEvent = false;
		const unsubscribe = controls.onMaximizeChange((value) => {
			hasEvent = true;
			if (isActive) setIsMaximized(value);
		});
		void controls.isMaximized().then((value) => {
			if (isActive && !hasEvent) setIsMaximized(value);
		});
		return () => {
			isActive = false;
			unsubscribe();
		};
	}, [controls, frame.controls]);

	if (!controls) return null;
	if (frame.controls === "native") {
		return (
			<div aria-hidden className={cn("shrink-0 self-stretch", NATIVE_CONTROLS_WIDTH, className)} />
		);
	}
	return (
		<div className={cn("flex shrink-0 self-stretch", className)}>
			{frame.controls === "all" && (
				<>
					<ControlButton label="Minimize" onClick={() => void controls.minimize()}>
						<Minus aria-hidden />
					</ControlButton>
					<ControlButton
						label={isMaximized ? "Restore" : "Maximize"}
						onClick={() => void controls.toggleMaximize()}
					>
						{isMaximized ? <Copy aria-hidden /> : <Square aria-hidden />}
					</ControlButton>
				</>
			)}
			<ControlButton label="Close" isDanger onClick={() => void controls.close()}>
				<X aria-hidden />
			</ControlButton>
		</div>
	);
}

// Not IconButton: caption buttons fill the bar's full height edge to edge, as the OS's own do.
function ControlButton({
	label,
	onClick,
	isDanger = false,
	children,
}: {
	label: string;
	onClick: () => void;
	isDanger?: boolean;
	children: ReactNode;
}) {
	return (
		<button
			type="button"
			aria-label={label}
			title={label}
			onClick={onClick}
			className={cn(
				"inline-flex w-12 items-center justify-center text-muted-foreground outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset [&_svg]:size-4",
				isDanger
					? "hover:bg-destructive hover:text-destructive-foreground"
					: "hover:bg-foreground/10 hover:text-foreground",
			)}
		>
			{children}
		</button>
	);
}
