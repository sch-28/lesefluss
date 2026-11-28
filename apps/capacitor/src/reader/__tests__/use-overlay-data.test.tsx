import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Book } from "@/services/db/schema";
import { render } from "../../test/render";
import { createPositionController, type PositionController } from "../position/controller";
import type { SaveWriter } from "../position/save-writer";
import { useOverlayData } from "../shell/use-overlay-data";

const announce = vi.fn();
vi.mock("@/pages/reader/reader-announcer", () => ({ announce: (t: string) => announce(t) }));

type Divider = { paragraphIndex: number; divider: { label: string; passed: boolean } };
let goalDivider: Divider | undefined;
const goalWords: number[] = [];
vi.mock("@/pages/reader/use-reader-goal", () => ({
	useReaderGoal: (_book: unknown, word: number) => {
		goalWords.push(word);
		return { goalDivider, reportFurthestRead: () => {} };
	},
}));

const book = { id: "b", wordPosition: 0 } as unknown as Book;
const divider = (passed: boolean): Divider => ({
	paragraphIndex: 10,
	divider: { label: "5%", passed },
});

function Probe({ tick, controller }: { tick: number; controller?: PositionController }) {
	useOverlayData(null, book, controller, new Map());
	return <span>{tick}</span>;
}

describe("useOverlayData goal announcement", () => {
	beforeEach(() => {
		announce.mockClear();
		goalDivider = undefined;
	});

	it("does not announce a target already met when the goal loads", async () => {
		const view = await render(<Probe tick={0} />);
		goalDivider = divider(true);
		await view.rerender(<Probe tick={1} />);
		expect(announce).not.toHaveBeenCalled();
		view.unmount();
	});

	it("announces a target met while reading", async () => {
		goalDivider = divider(false);
		const view = await render(<Probe tick={0} />);
		goalDivider = divider(true);
		await view.rerender(<Probe tick={1} />);
		expect(announce).toHaveBeenCalledWith("Today's target met");
		view.unmount();
	});
});

describe("useOverlayData goal word (LESE-238)", () => {
	const writer: SaveWriter = {
		save: () => {},
		flush: async () => true,
		adopt: () => {},
		skipped: () => {},
		lowered: () => false,
		dispose: async () => {},
	};

	it("a jump (a browse) and Back give the goal no word but the kept one", async () => {
		const controller = createPositionController({ word: 100, wordCount: 10_000, writer });
		goalWords.length = 0;
		const view = await render(<Probe tick={0} controller={controller} />);
		await act(async () => controller.jump(8000));
		await act(async () => controller.back());
		expect(new Set(goalWords)).toEqual(new Set([0, 100]));
		view.unmount();
		controller.dispose();
	});
});
