type OutsideEvent = Event & { detail?: { originalEvent?: Event } };

/**
 * Wraps an overlay's `onInteractOutside`: a tap on a toast (its Undo) is not a
 * tap outside, so the open sheet or popover stays open under it.
 */
export function keepOpenOnToast<E extends OutsideEvent>(handler?: (event: E) => void) {
	return (event: E) => {
		const target = event.detail?.originalEvent?.target ?? event.target;
		if (target instanceof Element && target.closest("[data-sonner-toaster]"))
			event.preventDefault();
		handler?.(event);
	};
}
