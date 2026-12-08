import { Button } from "@lesefluss/ui/button";
import { Check, Copy } from "lucide-react";
import * as React from "react";

const COPIED_MS = 2000;
// Long enough for an installed app to take the link and send the browser to the background.
export const APP_OPEN_GRACE_MS = 2000;

/**
 * True once the page has stayed in front for the grace period. The app that takes
 * the hand-over link puts the browser in the background, so this stays false then.
 */
export function useStillHere(graceMs = APP_OPEN_GRACE_MS): boolean {
	const [isStillHere, setIsStillHere] = React.useState(false);
	React.useEffect(() => {
		let isDue = false;
		const showIfVisible = () => {
			if (isDue && document.visibilityState === "visible") setIsStillHere(true);
		};
		const timer = window.setTimeout(() => {
			isDue = true;
			showIfVisible();
		}, graceMs);
		document.addEventListener("visibilitychange", showIfVisible);
		return () => {
			window.clearTimeout(timer);
			document.removeEventListener("visibilitychange", showIfVisible);
		};
	}, [graceMs]);
	return isStillHere;
}

/**
 * The one-time code to paste into the app when its link did not open it (LESE-399).
 * Rendered hidden until `isShown` so it holds its height: the page centres its column,
 * and a block appearing later would move the Open Lesefluss button under the user's thumb.
 */
export function HandoverCode({
	code,
	isPhone,
	isShown = true,
}: {
	code: string;
	isPhone: boolean;
	isShown?: boolean;
}) {
	const codeRef = React.useRef<HTMLElement>(null);
	const [isCopied, setIsCopied] = React.useState(false);
	const helpId = React.useId();

	React.useEffect(() => {
		if (!isCopied) return;
		const timer = window.setTimeout(() => setIsCopied(false), COPIED_MS);
		return () => window.clearTimeout(timer);
	}, [isCopied]);

	const copy = async () => {
		try {
			await navigator.clipboard.writeText(code);
			setIsCopied(true);
		} catch {
			// Without clipboard access the code is selected, ready for the system's copy.
			const node = codeRef.current;
			if (node) window.getSelection()?.selectAllChildren(node);
		}
	};

	return (
		<section
			className={isShown ? "mt-8 text-left" : "invisible mt-8 text-left"}
			aria-hidden={!isShown}
			data-testid="handover-code"
		>
			<div className="flex items-center gap-3">
				<span className="h-px flex-1 bg-border" />
				<h2 className="m-0 font-medium text-muted-foreground text-xs">
					{isPhone
						? "Still here? Paste this code in the app"
						: "App didn't open? Paste this code in the app"}
				</h2>
				<span className="h-px flex-1 bg-border" />
			</div>
			<div className="mt-4 flex items-center gap-2 rounded-lg border border-border bg-muted/40 p-2">
				<code
					ref={codeRef}
					aria-describedby={helpId}
					className="min-w-0 flex-1 select-all break-all px-2 font-mono text-xs"
				>
					{code}
				</code>
				<Button type="button" variant="outline" size="sm" onClick={copy} aria-live="polite">
					{isCopied ? <Check aria-hidden /> : <Copy aria-hidden />}
					{isCopied ? "Copied" : "Copy"}
				</Button>
			</div>
			<p id={helpId} className="mt-3 text-muted-foreground text-xs">
				In the app: Settings › Cloud sync › Enter code from your browser. Works once, for 5 minutes,
				and only in the app that started this sign-in.
			</p>
		</section>
	);
}
