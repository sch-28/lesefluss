import { Popover as PopoverPrimitive } from "radix-ui";
import type * as React from "react";

import { useOverlayBack, useOverlayOpen } from "../lib/overlay-back";
import { keepOpenOnToast } from "../lib/toast-outside";
import { cn } from "../lib/utils";
import { PAGE_GUTTER } from "./dropdown-menu";

function Popover({
	open,
	defaultOpen,
	onOpenChange,
	...props
}: React.ComponentProps<typeof PopoverPrimitive.Root>) {
	const [isOpen, setOpen] = useOverlayOpen(open, defaultOpen, onOpenChange);
	useOverlayBack(isOpen, () => setOpen(false));
	return (
		<PopoverPrimitive.Root data-slot="popover" open={isOpen} onOpenChange={setOpen} {...props} />
	);
}

function PopoverTrigger({ ...props }: React.ComponentProps<typeof PopoverPrimitive.Trigger>) {
	return <PopoverPrimitive.Trigger data-slot="popover-trigger" {...props} />;
}

function PopoverAnchor({ ...props }: React.ComponentProps<typeof PopoverPrimitive.Anchor>) {
	return <PopoverPrimitive.Anchor data-slot="popover-anchor" {...props} />;
}

function PopoverContent({
	className,
	align = "center",
	sideOffset = 4,
	collisionPadding = PAGE_GUTTER,
	...props
}: React.ComponentProps<typeof PopoverPrimitive.Content>) {
	return (
		<PopoverPrimitive.Portal>
			<PopoverPrimitive.Content
				data-slot="popover-content"
				align={align}
				sideOffset={sideOffset}
				collisionPadding={collisionPadding}
				className={cn(
					"z-50 w-72 origin-(--radix-popover-content-transform-origin) rounded-lg border border-border bg-popover p-3 text-popover-foreground shadow-xl outline-none",
					"data-[state=closed]:pointer-events-none! data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 data-[state=closed]:animate-out data-[state=open]:animate-in",
					"data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2",
					"data-[state=closed]:[animation-duration:140ms] data-[state=open]:[animation-duration:180ms]",
					"data-[state=open]:[animation-timing-function:cubic-bezier(0.16,1,0.3,1)]",
					className,
				)}
				{...props}
				onInteractOutside={keepOpenOnToast(props.onInteractOutside)}
			/>
		</PopoverPrimitive.Portal>
	);
}

export { Popover, PopoverAnchor, PopoverContent, PopoverTrigger };
