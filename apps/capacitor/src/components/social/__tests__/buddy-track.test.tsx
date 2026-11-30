import { afterEach, describe, expect, it } from "vitest";
import { type Rendered, render } from "../../../test/render";
import { BuddyTrack, type TrackRider } from "../buddy-track";

const rider = (key: string, percent: number): TrackRider => ({
	key,
	name: key,
	avatarUrl: null,
	percent,
	label: `${key} label`,
});

describe("BuddyTrack", () => {
	let view: Rendered | undefined;
	afterEach(() => view?.unmount());

	it("hangs a label at either end inwards, so the track's clip never cuts it (LESE-331)", async () => {
		view = await render(
			<BuddyTrack riders={[rider("start", 0), rider("middle", 50), rider("end", 100)]} isInstant />,
		);
		const label = (key: string) =>
			[...(view?.container.querySelectorAll("span") ?? [])].find(
				(span) => span.textContent === `${key} label`,
			);
		expect(label("start")?.className).toContain("left-0");
		expect(label("end")?.className).toContain("right-0");
		expect(label("middle")?.className).toContain("-translate-x-1/2");
	});
});
