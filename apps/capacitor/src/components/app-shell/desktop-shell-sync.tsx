import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { useContinueReading } from "@/hooks/use-continue-reading";
import { flushPendingSaves } from "@/services/db";
import { getDesktopBridge } from "@/services/desktop";

/**
 * The desktop shell's side of the tray (LESE-126.8): the book Continue opens, the
 * tray's actions, and saving the reading position before a quit or a hide to the tray.
 * Renders nothing; mounted only in the desktop app.
 */
export function DesktopShellSync() {
	const navigate = useNavigate();
	const continueReading = useContinueReading();
	const inProgress =
		continueReading && continueReading.book.finishedAt == null ? continueReading : null;
	const openRef = useRef<(() => void) | null>(null);
	openRef.current = inProgress?.open ?? null;
	const title = inProgress?.book.title ?? null;

	useEffect(() => {
		const desktop = getDesktopBridge();
		if (!desktop) return;
		const stopFlush = desktop.lifecycle.onFlushRequest(flushPendingSaves);
		const stopActions = desktop.tray.onAction((action) => {
			if (action === "continue") openRef.current?.();
			else void navigate({ to: "/tabs/settings" });
		});
		return () => {
			stopFlush();
			stopActions();
		};
	}, [navigate]);

	useEffect(() => {
		void getDesktopBridge()
			?.tray.setContinueBook(title)
			.catch(() => {});
	}, [title]);

	return null;
}
