import { useEffect, useState } from "react";

/** A spinner only for a wait longer than this; a quick one shows none. */
export const SPINNER_DELAY_MS = 300;

/** True once `isOn` has held for `delayMs`. */
export function useLate(isOn: boolean, delayMs = SPINNER_DELAY_MS) {
	const [isLate, setLate] = useState(false);
	useEffect(() => {
		setLate(false);
		if (!isOn) return;
		const timer = setTimeout(() => setLate(true), delayMs);
		return () => clearTimeout(timer);
	}, [isOn, delayMs]);
	return isOn && isLate;
}
