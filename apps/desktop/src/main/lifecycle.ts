// before-quit sets it and the window's close handler reads it: without it close-to-tray
// would catch the close of a quit and the app could never quit.

let isQuitting = false;

export function markQuitting(): void {
	isQuitting = true;
}

export function isQuittingApp(): boolean {
	return isQuitting;
}
