import { Download, RotateCw } from "lucide-react";
import { showPromptToast } from "@/components/prompt-toast";
import { toast } from "@/components/toast";
import type { DesktopUpdater } from "../desktop";
import { showUpdateToast } from "./update-toast";

const PROGRESS_TOAST_ID = "desktop-update";
const NOT_VERIFIED = "Update failed: it could not be verified, so nothing was installed.";

function isSignatureError(err: unknown): boolean {
	return String(err instanceof Error ? err.message : err).includes("E_UPDATE_SIGNATURE");
}

async function downloadAndOfferRestart(updater: DesktopUpdater): Promise<void> {
	toast.loading("Downloading the update…", { id: PROGRESS_TOAST_ID });
	try {
		await updater.download();
	} catch (err) {
		toast.error(
			isSignatureError(err)
				? NOT_VERIFIED
				: "Update failed: the download did not finish. Try again later.",
			{ id: PROGRESS_TOAST_ID },
		);
		return;
	}
	toast.dismiss(PROGRESS_TOAST_ID);
	showPromptToast({
		icon: RotateCw,
		title: "Update ready",
		body: "Restart Lesefluss to finish the update.",
		primaryLabel: "Restart",
		secondaryLabel: "Later",
		onPrimary: () => {
			updater.install().catch((err) => {
				toast.error(
					isSignatureError(err)
						? NOT_VERIFIED
						: "Update failed: Lesefluss could not restart into the new version. Try again later.",
				);
			});
		},
		onSecondary: () => {},
	});
}

/**
 * The desktop app's update offer: in place for an AppImage or a Windows install, the
 * release page for a deb. The main process decides; nothing here touches a file.
 */
export async function checkDesktopUpdate(opts: {
	updater: DesktopUpdater;
	openExternal(url: string): Promise<void>;
	mutedVersion: string | null;
	mute(version: string): void;
}): Promise<void> {
	const offer = await opts.updater.check();
	if (!offer || offer.version === opts.mutedVersion) return;
	if (offer.action === "install") {
		showUpdateToast({
			version: offer.version,
			onUpdate: () => void downloadAndOfferRestart(opts.updater),
			onHide: () => opts.mute(offer.version),
		});
		return;
	}
	showPromptToast({
		icon: Download,
		title: "Update available",
		body: `Version ${offer.version} is out. Download it from the release page.`,
		primaryLabel: "Download",
		primaryIcon: Download,
		secondaryLabel: "Hide",
		onPrimary: () => void opts.openExternal(offer.url),
		onSecondary: () => opts.mute(offer.version),
	});
}
