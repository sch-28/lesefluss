import { Button } from "@lesefluss/ui/button";
import {
	Drawer,
	DrawerContent,
	DrawerDescription,
	DrawerFooter,
	DrawerTitle,
} from "@lesefluss/ui/drawer";
import { SegmentedControl } from "@lesefluss/ui/segmented-control";
import { Switch } from "@lesefluss/ui/switch";
import { cn } from "@lesefluss/ui/utils";
import { Loader2, Share2 } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	renderShareCard,
	type ShareCardData,
	type ShareCardFormat,
} from "../../services/share-card/render";
import { shareCardImage } from "../../services/share-card/share";
import { toast } from "../toast";
import { useShareHandle } from "./use-share-handle";

const VAUL_EXIT_MS = 500;

const FORMATS: { id: ShareCardFormat; label: string }[] = [
	{ id: "story", label: "Story" },
	{ id: "square", label: "Square" },
];

function useCardImage(data: ShareCardData | null, format: ShareCardFormat, showHandle: boolean) {
	const [card, setCard] = useState<{ blob: Blob; url: string } | null>(null);
	useEffect(() => {
		let isCurrent = true;
		let url: string | null = null;
		setCard(null);
		if (!data) return;
		renderShareCard(data, { format, showHandle })
			.then((blob) => {
				if (!isCurrent) return;
				url = URL.createObjectURL(blob);
				setCard({ blob, url });
			})
			.catch(() => {
				if (isCurrent) toast.error("Couldn't draw the card");
			});
		return () => {
			isCurrent = false;
			if (url) URL.revokeObjectURL(url);
		};
	}, [data, format, showHandle]);
	return card;
}

export type ShareCardSheetProps = {
	/** Must keep its identity between renders; null while the caller has nothing to draw yet. */
	card: ShareCardData | null;
	onClose: () => void;
	filename: string;
	title?: string;
	description?: string;
	/** Session and speed cards may carry the handle; quote and stats cards never do. */
	withHandle?: boolean;
	/** Shown instead of the preview, with the share action disabled. */
	empty?: string | null;
	/** Above the preview, e.g. a period picker. */
	header?: ReactNode;
	/** Between the preview and the actions, e.g. what the card includes. */
	children?: ReactNode;
	shareLabel?: string;
	/** A second action under the primary one. */
	secondary?: ReactNode;
	/** False hides the format switch and the share action, e.g. while only text can be shared. */
	isImageOffered?: boolean;
	/** Replaces the whole body while set: a further step of the same sheet. */
	panel?: ReactNode;
	/** Lets a caller close the sheet with its closing animation. */
	closeRef?: { current: (() => void) | null };
};

/** Mount it while there is a card to share. */
export function ShareCardSheet({
	card: cardData,
	onClose,
	filename,
	title = "Share card",
	description = "An image of these stats to share.",
	withHandle = true,
	empty = null,
	header,
	children,
	shareLabel = "Share",
	secondary,
	isImageOffered = true,
	panel,
	closeRef,
}: ShareCardSheetProps) {
	const [isOpen, setIsOpen] = useState(true);
	const [format, setFormat] = useState<ShareCardFormat>("story");
	const [showHandle, setShowHandle] = useState(true);
	const [isSharing, setIsSharing] = useState(false);
	const shareHandle = useShareHandle();
	const handle = withHandle ? shareHandle : null;
	const data = useMemo(() => {
		if (!cardData || empty) return null;
		return cardData.kind === "book" || cardData.kind === "speed"
			? { ...cardData, handle }
			: cardData;
	}, [cardData, handle, empty]);
	const card = useCardImage(data, format, showHandle && handle !== null);
	const hasClosedRef = useRef(false);
	const finishClose = () => {
		if (hasClosedRef.current) return;
		hasClosedRef.current = true;
		onClose();
	};
	// vaul calls onAnimationEnd only for closes it starts itself (drag, overlay, Esc), not when its
	// controlled `open` turns false, so a close from here waits out its 0.5 s exit on its own.
	const close = () => {
		setIsOpen(false);
		setTimeout(finishClose, VAUL_EXIT_MS);
	};
	if (closeRef) closeRef.current = close;
	// A further step keeps the card step's height, so the sheet does not jump between steps.
	// Followed while the card step shows, not read once at open: the drawer's portal mounts the
	// body after the first commit, and the step's async rows settle later still (LESE-118.3).
	const [cardHeight, setCardHeight] = useState<number | undefined>(undefined);
	const hasPanel = panel != null;
	const hasPanelRef = useRef(hasPanel);
	hasPanelRef.current = hasPanel;
	const bodyRef = useCallback((body: HTMLDivElement | null) => {
		if (!body) return;
		const measure = () => {
			if (!hasPanelRef.current) setCardHeight(body.offsetHeight);
		};
		measure();
		if (typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(measure);
		observer.observe(body);
		return () => observer.disconnect();
	}, []);

	const share = async () => {
		if (!card) return;
		setIsSharing(true);
		try {
			const outcome = await shareCardImage(card.blob, `${filename}-${format}.png`);
			if (outcome === "saved") toast.success("Card saved");
			if (outcome !== "cancelled") close();
		} catch {
			toast.error("Couldn't share the card");
		} finally {
			setIsSharing(false);
		}
	};

	return (
		<Drawer
			open={isOpen}
			onOpenChange={setIsOpen}
			onAnimationEnd={(open) => {
				if (!open) finishClose();
			}}
		>
			<DrawerContent data-testid="share-card-sheet">
				<div
					ref={bodyRef}
					data-testid="share-card-body"
					className="flex min-h-0 flex-1 flex-col"
					style={hasPanel ? { minHeight: cardHeight } : undefined}
				>
					{panel ?? (
						<>
							<div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
								<div className="flex items-center justify-between gap-3 px-5 pt-2 pb-3">
									<DrawerTitle>{title}</DrawerTitle>
									<DrawerDescription className="sr-only">{description}</DrawerDescription>
									{isImageOffered && (
										<SegmentedControl
											aria-label="Format"
											value={format}
											onValueChange={setFormat}
											options={FORMATS.map((f) => ({ value: f.id, label: f.label }))}
											className="w-auto"
										/>
									)}
								</div>
								{header && <div className="px-5 pb-3">{header}</div>}
								<div className="flex shrink-0 justify-center px-5">
									<div
										className={cn(
											"flex items-center justify-center overflow-hidden rounded-xl bg-muted",
											format === "story" ? "aspect-[9/16] h-[46vh]" : "aspect-square h-[34vh]",
										)}
									>
										{empty ? (
											<p
												className="px-6 text-center text-muted-foreground text-sm"
												data-testid="share-card-empty"
											>
												{empty}
											</p>
										) : card ? (
											<img
												src={card.url}
												alt="Share card preview"
												draggable={false}
												className="size-full object-contain"
												data-testid="share-card-preview"
											/>
										) : (
											<Loader2 className="size-8 animate-spin text-muted-foreground" />
										)}
									</div>
								</div>
								{handle && (
									<div className="mx-5 mt-3 flex items-center justify-between text-sm">
										<span id="share-card-handle">Show @{handle}</span>
										<Switch
											aria-labelledby="share-card-handle"
											checked={showHandle}
											onCheckedChange={setShowHandle}
										/>
									</div>
								)}
								{children && <div className="mx-5 mt-3 flex flex-col gap-3">{children}</div>}
							</div>
							<DrawerFooter className="md:items-end">
								{isImageOffered && (
									<Button disabled={!card || isSharing || !!empty} onClick={() => void share()}>
										{isSharing ? <Loader2 className="animate-spin" /> : <Share2 />}
										{shareLabel}
									</Button>
								)}
								{secondary}
							</DrawerFooter>
						</>
					)}
				</div>
			</DrawerContent>
		</Drawer>
	);
}
