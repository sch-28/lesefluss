type Point = { x: number; y: number };
type TapAt = (at: Point) => boolean;

/** The first of `taps` to act on a tap takes it; none given, there is no such tap. */
export function anyTapOf(...taps: (TapAt | undefined)[]): TapAt | undefined {
	const given = taps.filter((tap) => tap !== undefined);
	return given.length ? (at) => given.some((tap) => tap(at)) : undefined;
}
