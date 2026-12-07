import { afterEach, describe, expect, it } from "vitest";
import { type Rendered, render } from "@/test/render";
import { createRunStore } from "../run-store";

const runs = createRunStore<string>("idle");
function Probe({ id }: { id: string }) {
	return <p>{runs.useRun(id)}</p>;
}

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	runs.reset();
});

describe("createRunStore (LESE-367)", () => {
	it("holds a run's state past the page that started it, watched only while a page shows it", async () => {
		const controller = runs.begin("a");
		view = await render(<Probe id="a" />);
		expect(runs.isWatched("a")).toBe(true);
		runs.set("a", "running");
		await view.rerender(<Probe id="a" />);
		expect(view.text()).toBe("running");
		view.unmount();
		view = undefined;
		expect(runs.isWatched("a")).toBe(false);
		expect(controller.signal.aborted).toBe(false);
		view = await render(<Probe id="a" />);
		expect(view.text()).toBe("running");
		runs.abort("a");
		expect(controller.signal.aborted).toBe(true);
	});
});
