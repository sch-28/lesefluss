import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Book } from "@/services/db/schema";
import { render } from "../../test/render";
import { useOverlayData } from "../shell/use-overlay-data";

const announce = vi.fn();
vi.mock("@/pages/reader/reader-announcer", () => ({ announce: (t: string) => announce(t) }));

type Divider = { paragraphIndex: number; divider: { label: string; passed: boolean } };
let goalDivider: Divider | undefined;
vi.mock("@/pages/reader/use-reader-goal", () => ({
	useReaderGoal: () => ({ goalDivider, reportFurthestRead: () => {} }),
}));

const book = { id: "b", wordPosition: 0 } as unknown as Book;
const divider = (passed: boolean): Divider => ({
	paragraphIndex: 10,
	divider: { label: "5%", passed },
});

function Probe({ tick }: { tick: number }) {
	useOverlayData(null, book, undefined, new Map());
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
