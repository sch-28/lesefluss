import { Button } from "@lesefluss/ui/button";
import { Drawer, DrawerContent, DrawerHeader, DrawerTitle } from "@lesefluss/ui/drawer";
import { IconButton } from "@lesefluss/ui/icon-button";
import { cn } from "@lesefluss/ui/utils";
import { LayoutGrid, X } from "lucide-react";
import { useState } from "react";
import { useTheme } from "@/contexts/theme-context";
import { useMediaQuery } from "@/hooks/use-media-query";
import type { PageRenderer } from "../pages/page-renderer";
import { ThumbnailGrid } from "../pages/thumbnail-grid";

/** The page bar's button to the book's pages as thumbnails, in a sheet; a tap is a jump there, as Go to page is. */
export function PageThumbnails({
	renderer,
	page,
	onJump,
}: {
	renderer: PageRenderer;
	page: number;
	onJump: (page: number) => void;
}) {
	const [isOpen, setOpen] = useState(false);
	const onClose = () => setOpen(false);
	const { theme } = useTheme();
	const isSidePanel = useMediaQuery("(min-width: 768px)");
	return (
		<>
			<IconButton
				aria-label="Page thumbnails"
				title="Page thumbnails"
				onClick={() => setOpen(true)}
				data-testid="page-thumbnails-open"
			>
				<LayoutGrid className="size-4" />
			</IconButton>
			<Drawer
				open={isOpen}
				onOpenChange={(open) => !open && onClose()}
				{...(isSidePanel && { direction: "right" as const })}
			>
				<DrawerContent
					aria-describedby={undefined}
					className={cn(
						"h-full md:data-[vaul-drawer-direction=right]:max-w-md",
						theme ? `reader-theme-${theme}` : undefined,
					)}
					data-testid="page-thumbnails-sheet"
				>
					<DrawerHeader className="flex-row items-center gap-2 pr-1 pb-2">
						<DrawerTitle className="min-w-0 flex-1">Pages</DrawerTitle>
						<Button variant="ghost" size="icon" onClick={onClose} aria-label="Close" title="Close">
							<X />
						</Button>
					</DrawerHeader>
					{isOpen && (
						<ThumbnailGrid
							renderer={renderer}
							current={page}
							onPick={(to) => {
								onClose();
								onJump(to);
							}}
						/>
					)}
				</DrawerContent>
			</Drawer>
		</>
	);
}
