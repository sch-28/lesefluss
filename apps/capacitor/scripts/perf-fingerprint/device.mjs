export function flag(name) {
	const at = process.argv.indexOf(`--${name}`);
	return at === -1 ? undefined : process.argv[at + 1];
}

/** The adb serial: required, so a run never lands on whatever phone is plugged in. */
export function deviceArg() {
	const device = flag("device");
	if (!device) throw new Error("--device <adb serial> is required");
	return device;
}
