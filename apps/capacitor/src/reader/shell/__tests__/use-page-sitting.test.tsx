import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "../../../test/render";
import type { PositionController } from "../../position/controller";
import { usePageSitting } from "../use-page-sitting";

const session = vi.hoisted(() => ({ options: [] as unknown[] }));
const toastInfo = vi.hoisted(() => vi.fn());

vi.mock("@/pages/reader/use-reading-session", () => ({
	useReadingSession: (options: unknown) => {
		session.options.push(options);
		return {
			markActivity: vi.fn(),
			endSession: vi.fn(),
			discardSession: vi.fn(),
			rewindSession: vi.fn(),
			backfillSession: vi.fn(),
		};
	},
}));
vi.mock("@/components/toast", () => ({ toast: { info: toastInfo } }));
vi.mock("../session-feed", () => ({
	feedSession: (
		_controller: PositionController,
		_sink: unknown,
		onRewound: (word: number, undo: () => void) => void,
	) => {
		onRewound(3600, () => {});
		return () => {};
	},
}));

const controller = { word: () => 3600, browseAnchor: () => null } as unknown as PositionController;

function Sitting(props: {
	controller?: PositionController;
	pageOf?: (word: number) => number;
	isPaused?: boolean;
}) {
	usePageSitting("b1", props.controller, props.pageOf, props.isPaused);
	return null;
}

describe("usePageSitting (LESE-300)", () => {
	let rendered: Rendered | undefined;
	beforeEach(() => {
		session.options = [];
		toastInfo.mockClear();
	});
	afterEach(() => rendered?.unmount());

	it("counts no words, and names a text PDF's moved place by its PDF page", async () => {
		rendered = await render(
			<Sitting controller={controller} pageOf={(word) => Math.floor(word / 250)} />,
		);
		expect(session.options.at(-1)).toMatchObject({ mode: "page", countsWords: false });
		expect(toastInfo).toHaveBeenCalledWith("Reading position moved to page 15", expect.anything());
	});

	it("runs no sitting before the reader has a controller", async () => {
		rendered = await render(<Sitting />);
		expect(session.options.at(-1)).toMatchObject({ isReading: false });
		expect(toastInfo).not.toHaveBeenCalled();
	});

	it("stops counting while the session is paused, as the text reader does (LESE-409)", async () => {
		rendered = await render(<Sitting controller={controller} isPaused />);
		expect(session.options.at(-1)).toMatchObject({ isReading: false });
		rendered.unmount();
		rendered = await render(<Sitting controller={controller} />);
		expect(session.options.at(-1)).toMatchObject({ isReading: true });
	});
});
