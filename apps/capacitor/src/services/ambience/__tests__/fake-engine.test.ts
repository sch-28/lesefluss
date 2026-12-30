import { expect, it, vi } from "vitest";
import { createFakeAmbienceEngine, type E2EAmbienceDriver } from "@/test-hooks/ambience";
import type { PianoPiece } from "../pieces";

it("the fake engine reports the piano status and piece a browser test sets, and counts skips", () => {
	const onStatus = vi.fn();
	const engine = createFakeAmbienceEngine(onStatus);
	const driver = (window as unknown as { __lesefluss_e2e_ambience: E2EAmbienceDriver })
		.__lesefluss_e2e_ambience;
	engine.apply({ mode: "playing", master: 0.5, layers: [{ id: "piano", volume: 0.5 }] });
	expect(onStatus).toHaveBeenLastCalledWith(
		{ piano: "playing" },
		{ piece: null, failed: [] },
		false,
	);
	const piece = { composer: "Bach", title: "Aria" } as PianoPiece;
	driver.setPiano({ piece });
	expect(onStatus).toHaveBeenLastCalledWith({ piano: "playing" }, { piece, failed: [] }, false);
	driver.setWaitingForTap(true);
	expect(onStatus.mock.lastCall?.[2]).toBe(true);
	driver.setStatuses({ piano: "not-downloaded" });
	expect(onStatus.mock.lastCall?.[0]).toEqual({ piano: "not-downloaded" });
	engine.skip();
	expect(driver.skips()).toBe(1);
});
