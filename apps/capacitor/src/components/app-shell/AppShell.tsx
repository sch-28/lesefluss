import type { ReactNode } from "react";
import { useFileDrop } from "../../contexts/file-drop-context";
import { AppUpdateBar } from "../app-update-bar";
import { ImportNotice, ImportProgressLine, importNoticeText } from "../import-progress-strip";
import { DesktopSidebar } from "./DesktopSidebar";
import { FileDropOverlay } from "./file-drop-overlay";
import { TabBar } from "./TabBar";

function DroppedFilesProgress() {
	const fileDrop = useFileDrop();
	const running = fileDrop?.running;
	if (!fileDrop || !running) return null;
	return (
		// Under the page header (HEADER_SHELL: a 48px row and a 1px border), so Back and
		// Add to library on the Add book page stay reachable while later files import.
		<div className="fixed inset-x-0 top-[calc(var(--safe-top)+3rem+1px)] z-30 bg-background md:left-[var(--side-nav-w)]">
			<ImportProgressLine progress={running.progress} />
			<ImportNotice text={importNoticeText(running)} onCancel={fileDrop.cancel} />
		</div>
	);
}

export function AppShell({ children }: { children: ReactNode }) {
	return (
		<>
			<DesktopSidebar />
			<TabBar />
			<AppUpdateBar />
			<FileDropOverlay />
			{/* Body is locked (height:100%, overflow:hidden) in variables.css so
			 * document scroll is dead. This div is the app's scroll container:
			 * viewport height, scrolls vertically, padded for the fixed bottom
			 * tab bar + sidebar.
			 *
			 * The id gives the router's scroll restoration a stable key for this
			 * container. Without it the cache is keyed by a generated nth-child
			 * path, which any change to the shell's markup invalidates. */}
			<div
				data-scroll-restoration-id="app-scroll"
				className="app-scroll h-screen overflow-y-auto bg-background pb-[calc(var(--tab-bar-h)+var(--safe-bottom))] text-foreground md:pb-0 md:pl-[var(--side-nav-w)] md:transition-[padding-left] md:duration-200"
			>
				<DroppedFilesProgress />
				{children}
			</div>
		</>
	);
}
