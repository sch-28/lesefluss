import { describe, expect, it, vi } from "vitest";
import { render } from "../../test/render";
import type { ReaderSession } from "../shell/reader-session";
import { usePlayingElsewhere } from "../shell/use-playing-elsewhere";

function Probe(props: { session: ReaderSession; isPlayingNow: () => boolean; isPlaying: boolean }) {
	usePlayingElsewhere(props.session, props.isPlayingNow, props.isPlaying);
	return null;
}

describe("the Quick RSVP window's playing state on the new reader", () => {
	it("I16: registers the window's live state with the session again each time it starts or stops playing, and leaving unregisters it", async () => {
		const unregister = vi.fn();
		const setIsPlayingElsewhere = vi.fn(() => unregister);
		const session = { setIsPlayingElsewhere } as unknown as ReaderSession;
		const isPlayingNow = () => false;
		const view = await render(
			<Probe session={session} isPlayingNow={isPlayingNow} isPlaying={false} />,
		);
		await view.rerender(<Probe session={session} isPlayingNow={isPlayingNow} isPlaying />);
		await view.rerender(<Probe session={session} isPlayingNow={isPlayingNow} isPlaying={false} />);
		expect(setIsPlayingElsewhere.mock.calls).toEqual([
			[isPlayingNow],
			[isPlayingNow],
			[isPlayingNow],
		]);
		expect(unregister).toHaveBeenCalledTimes(2);
		view.unmount();
		expect(unregister).toHaveBeenCalledTimes(3);
	});
});
