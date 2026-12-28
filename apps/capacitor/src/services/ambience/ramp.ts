/** Moves a gain to `value` from wherever it is now, a move under way included. */
export function ramp(param: AudioParam, value: number, context: BaseAudioContext, seconds: number) {
	const now = context.currentTime;
	const from = param.value;
	param.cancelScheduledValues(now);
	param.setValueAtTime(from, now);
	param.linearRampToValueAtTime(value, now + seconds);
}
