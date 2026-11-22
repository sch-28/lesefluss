import type { AfterInputFrames } from "./intent";

/** Undefined without a browser's frames: the input then counts as landed at once. */
export const afterThreeFrames: AfterInputFrames | undefined =
	typeof requestAnimationFrame === "function"
		? (done) =>
				requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(done)))
		: undefined;
