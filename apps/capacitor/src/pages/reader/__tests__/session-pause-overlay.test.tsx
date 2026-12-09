import { afterEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "../../../test/render";
import { SessionPauseOverlay } from "../session-pause-overlay";

type Finger = { identifier: number; clientX: number; clientY: number };

let rendered: Rendered | undefined;
afterEach(() => {
	rendered?.unmount();
	rendered = undefined;
});

const touch = (type: string, touches: Finger[], changedTouches: Finger[], timeStamp: number) =>
	Object.defineProperties(new Event(type), {
		touches: { value: touches },
		changedTouches: { value: changedTouches },
		timeStamp: { value: timeStamp },
	});

const a = { identifier: 0, clientX: 100, clientY: 200 };
const b = { identifier: 1, clientX: 200, clientY: 200 };

describe("SessionPauseOverlay", () => {
	it("resumes on a two-finger tap on the overlay, as on the page that paused", async () => {
		const onResume = vi.fn();
		rendered = await render(<SessionPauseOverlay onResume={onResume} />);
		const overlay = rendered.container.querySelector(
			"[data-testid=session-pause-overlay]",
		) as HTMLElement;
		overlay.dispatchEvent(touch("touchstart", [a, b], [a, b], 0));
		overlay.dispatchEvent(touch("touchend", [], [a, b], 120));
		expect(onResume).toHaveBeenCalledTimes(1);
	});
});
