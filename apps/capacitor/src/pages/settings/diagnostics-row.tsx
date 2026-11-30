import { cn } from "@lesefluss/ui/utils";
import { Bug, ChevronDown, Copy } from "lucide-react";
import { useEffect, useState } from "react";
import { LIST_ROW } from "@/components/list-row";
import { toast } from "@/components/toast";
import { type DeviceDiagnostics, getDeviceDiagnostics } from "@/services/telemetry";
import { copyToClipboard } from "@/utils/clipboard";
import { probeSafeArea, type SafeAreaProbe } from "@/utils/safe-area";

function viewportLine(): string | null {
	if (typeof window === "undefined") return null;
	return `viewport ${window.innerWidth}x${window.innerHeight} · screen ${window.screen.width}x${window.screen.height} · dpr ${window.devicePixelRatio}`;
}

// Electron's renderer is Chromium, not an Android WebView.
const ENGINE_NAMES: Record<string, string> = { web: "Browser", desktop: "Chromium" };

// Display only: telemetry keeps sending the raw values. App.getInfo has no version on web.
function engineLabel(device: DeviceDiagnostics): string | null {
	if (!device.webview) return null;
	return `${ENGINE_NAMES[device.platform] ?? "WebView"} ${device.webview}`;
}

function versionLabel(device: DeviceDiagnostics): string | null {
	return device.version === "unknown" ? null : `v${device.version}`;
}

function buildReport(device: DeviceDiagnostics | null, safeArea: SafeAreaProbe | null): string {
	const version = device && versionLabel(device);
	const lines = [
		version ? `Lesefluss ${version}` : "Lesefluss",
		[device?.platform ?? "unknown", device?.os, device && engineLabel(device)]
			.filter(Boolean)
			.join(" · "),
	];
	if (safeArea) {
		lines.push(
			`env    top ${safeArea.envTop} · bottom ${safeArea.envBottom}`,
			`var    top ${safeArea.varTop} · bottom ${safeArea.varBottom}`,
		);
	}
	const viewport = viewportLine();
	if (viewport) lines.push(viewport);
	return lines.join("\n");
}

export function DiagnosticsRow() {
	const [expanded, setExpanded] = useState(false);
	const [device, setDevice] = useState<DeviceDiagnostics | null>(null);
	const [safeArea, setSafeArea] = useState<SafeAreaProbe | null>(null);

	useEffect(() => {
		getDeviceDiagnostics()
			.then(setDevice)
			.catch(() => {});
	}, []);

	// Probed on open, not on mount: Capacitor injects the variables asynchronously
	// and re-injects them on every inset change (rotation, keyboard).
	const toggle = () => {
		if (!expanded) setSafeArea(probeSafeArea());
		setExpanded(!expanded);
	};

	const report = buildReport(device, safeArea);
	const subtitle = device
		? [versionLabel(device), engineLabel(device)].filter(Boolean).join(" · ") || device.platform
		: "Loading...";

	const copy = async () => {
		const ok = await copyToClipboard(report);
		if (ok) toast.success("Diagnostics copied");
		else toast.error("Could not copy diagnostics");
	};

	return (
		<div>
			<button
				type="button"
				onClick={toggle}
				className={cn(
					LIST_ROW,
					"w-full cursor-pointer text-left no-underline transition-colors hover:bg-muted/60",
				)}
			>
				<Bug className="size-5 text-muted-foreground" />
				<div className="min-w-0 flex-1">
					<div className="text-foreground text-sm">Diagnostics</div>
					<div className="text-muted-foreground text-xs">{subtitle}</div>
				</div>
				<ChevronDown
					className={`size-4 text-muted-foreground transition-transform ${expanded ? "rotate-180" : ""}`}
				/>
			</button>

			{expanded && (
				<div className="border-border border-t px-4 py-3">
					<pre className="overflow-x-auto whitespace-pre-wrap break-all font-mono text-2xs text-muted-foreground leading-relaxed">
						{report}
					</pre>
					<button
						type="button"
						onClick={copy}
						className="mt-3 flex cursor-pointer items-center gap-2 rounded-md border border-border px-3 py-1.5 font-medium text-foreground text-xs transition-colors hover:bg-muted/60"
					>
						<Copy className="size-3.5" />
						Copy
					</button>
				</div>
			)}
		</div>
	);
}
