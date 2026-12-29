import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAmbienceController, READER_GRACE_MS } from "../controller";
import type { PianoPiece } from "../pieces";
import type { AmbiencePlan } from "../plan";

const rain = { isOn: true, isAutoStart: true, mix: { master: 0.5, layers: { rain: 0.5 } } };
const byTap = { ...rain, isAutoStart: false };

function setup() {
	const plans: AmbiencePlan[] = [];
	const load = vi.fn(async () => () => ({
		apply: (plan: AmbiencePlan) => void plans.push(plan),
		retry: vi.fn(),
		skip: vi.fn(),
	}));
	const controller = createAmbienceController(load);
	return { controller, load, mode: () => plans[plans.length - 1]?.mode, plans };
}
const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("ambience controller", () => {
	it("loads the engine only once something is to be heard", async () => {
		const { controller, load, mode } = setup();
		controller.set({ ...rain, isOn: false });
		const release = controller.holdReader();
		release();
		controller.holdReader();
		await settle();
		expect(load).not.toHaveBeenCalled();
		controller.set(rain);
		await settle();
		expect(load).toHaveBeenCalledTimes(1);
		expect(mode()).toBe("playing");
	});

	it("plays only once every block is lifted", async () => {
		const { controller, mode } = setup();
		controller.set(rain);
		controller.holdReader();
		await settle();
		const lift = (["background", "session-paused", "voice"] as const).map(controller.block);
		expect(mode()).toBe("held");
		expect(controller.state()).toMatchObject({ isVoiceOn: true, isSessionPaused: true });
		lift[0]();
		lift[1]();
		expect(controller.state()).toMatchObject({ isVoiceOn: true, isSessionPaused: false });
		expect(mode()).toBe("held");
		lift[2]();
		expect(mode()).toBe("playing");
		expect(controller.state().isVoiceOn).toBe(false);
	});

	it("carries on over a remount and stops after the grace", async () => {
		const { controller, mode, plans } = setup();
		controller.set(rain);
		const close = controller.holdReader();
		await settle();
		close();
		await vi.advanceTimersByTimeAsync(READER_GRACE_MS - 1);
		const closeAgain = controller.holdReader();
		await vi.advanceTimersByTimeAsync(2 * READER_GRACE_MS);
		expect(plans.every((plan) => plan.mode === "playing")).toBe(true);
		closeAgain();
		await vi.advanceTimersByTimeAsync(READER_GRACE_MS);
		expect(mode()).toBe("released");
	});

	it("leaving a book under a pause or read-aloud starts nothing during the grace", async () => {
		const { controller, mode, plans } = setup();
		controller.set(rain);
		const close = controller.holdReader();
		await settle();
		const lift = controller.block("voice");
		const before = plans.length;
		close();
		lift();
		await vi.advanceTimersByTimeAsync(READER_GRACE_MS);
		expect(plans.slice(before).some((plan) => plan.mode === "playing")).toBe(false);
		expect(mode()).toBe("released");
	});

	it("an engine that does not load says so on every wanted sound, and retry loads it", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const apply = vi.fn();
		const load = vi
			.fn(async () => () => ({ apply, retry: vi.fn(), skip: vi.fn() }))
			.mockRejectedValueOnce(new Error("chunk"));
		const controller = createAmbienceController(load);
		controller.set(rain);
		controller.holdReader();
		expect(controller.state().statuses).toEqual({ rain: "loading" });
		await settle();
		expect(controller.state().statuses).toEqual({ rain: "needs-connection" });
		controller.retry();
		await settle();
		expect(apply).toHaveBeenCalledWith(expect.objectContaining({ mode: "playing" }));
		vi.restoreAllMocks();
	});

	it("an engine that throws leaves the reader alone", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const controller = createAmbienceController(async () => () => ({
			apply: () => {
				throw new Error("no audio device");
			},
			retry: () => {},
			skip: () => {},
		}));
		controller.set(rain);
		controller.holdReader();
		await settle();
		expect(() => controller.preview(rain.mix)).not.toThrow();
		expect(controller.state().statuses).toEqual({ rain: "failed" });
		vi.restoreAllMocks();
	});

	it("passes on the piano's piece and failures, and Skip to the engine once there is one", async () => {
		const aria = { composer: "Bach", title: "Aria" } as PianoPiece;
		const broken = { composer: "Satie", title: "Gymnopedie" } as PianoPiece;
		const skip = vi.fn();
		const controller = createAmbienceController(async () => (onStatus) => ({
			apply: () => onStatus({ piano: "playing" }, { piece: aria, failed: [broken] }),
			retry: () => {},
			skip,
		}));
		controller.skip();
		controller.set({ ...rain, mix: { master: 0.5, layers: { piano: 0.5 } } });
		controller.holdReader();
		await settle();
		expect(controller.state().piano).toEqual({ piece: aria, failed: [broken] });
		controller.skip();
		expect(skip).toHaveBeenCalledTimes(1);
	});

	it("turned off while the engine loads, no sound keeps loading", async () => {
		const { controller, mode } = setup();
		controller.set(rain);
		controller.holdReader();
		expect(controller.state().statuses).toEqual({ rain: "loading" });
		controller.set({ ...rain, isOn: false });
		await settle();
		expect(mode()).not.toBe("playing");
		expect(controller.state().statuses).toEqual({});
	});

	it("retry starts an engine whose audio was unavailable", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		let isBroken = true;
		const controller = createAmbienceController(async () => (onStatus) => ({
			apply: () => {
				if (isBroken) throw new Error("no audio device");
				onStatus({ rain: "playing" }, { piece: null, failed: [] });
			},
			retry: () => {},
			skip: () => {},
		}));
		controller.set(rain);
		controller.holdReader();
		await settle();
		isBroken = false;
		controller.retry();
		expect(controller.state().statuses).toEqual({ rain: "playing" });
		vi.restoreAllMocks();
	});
});

describe("what starts a sitting", () => {
	it("a book starts the mix by itself, gently; a tap does not", async () => {
		const { controller, plans } = setup();
		controller.set(rain);
		controller.holdReader();
		await settle();
		expect(plans.at(-1)).toMatchObject({ mode: "playing", isGentle: true });
		controller.start();
		expect(plans.at(-1)).toMatchObject({ mode: "playing", isGentle: false });
	});

	it("with the start switch off a book is silent until a tap, in every book", async () => {
		const { controller, load, mode } = setup();
		controller.set(byTap);
		const close = controller.holdReader();
		await settle();
		expect(load).not.toHaveBeenCalled();
		controller.start();
		await settle();
		expect(mode()).toBe("playing");
		close();
		await vi.advanceTimersByTimeAsync(READER_GRACE_MS);
		expect(controller.state().isStarted).toBe(false);
		controller.holdReader();
		await settle();
		expect(mode()).toBe("released");
	});

	it("the switch turned off while a book plays leaves that sitting alone", async () => {
		const { controller, mode } = setup();
		controller.set(rain);
		controller.holdReader();
		await settle();
		controller.set(byTap);
		expect(mode()).toBe("playing");
	});

	it("a synced mix waits under the one playing until Start or the next book", async () => {
		const { controller } = setup();
		controller.keepPlaying("other");
		expect(controller.state().kept).toBeNull();
		controller.set(rain);
		const close = controller.holdReader();
		await settle();
		controller.keepPlaying("other");
		expect(controller.state().kept).toEqual({ mix: rain.mix, incoming: "other" });
		controller.start();
		expect(controller.state().kept).toBeNull();
		controller.keepPlaying("third");
		close();
		await vi.advanceTimersByTimeAsync(READER_GRACE_MS);
		expect(controller.state().kept).toBeNull();
	});
});

describe("the settings page", () => {
	it("is silent until a tap and stops at once when it is left", async () => {
		const { controller, load, mode } = setup();
		controller.set(rain);
		const leave = controller.holdPreview();
		await settle();
		expect(controller.state().isPreview).toBe(true);
		expect(load).not.toHaveBeenCalled();
		controller.start();
		await settle();
		expect(mode()).toBe("playing");
		leave();
		expect(mode()).toBe("released");
		expect(controller.state()).toMatchObject({ isStarted: false, isPreview: false });
	});

	it("a start after everything closed begins neither the page nor a book with the start switch off", async () => {
		const { controller, load } = setup();
		controller.set(byTap);
		const leave = controller.holdPreview();
		leave();
		controller.start();
		expect(controller.state().isStarted).toBe(false);
		controller.holdPreview()();
		controller.holdReader();
		await settle();
		expect(load).not.toHaveBeenCalled();
	});

	it("over an open book leaves the sound to the book", async () => {
		const { controller, mode, plans } = setup();
		controller.set(rain);
		const close = controller.holdReader();
		await settle();
		const leave = controller.holdPreview();
		expect(controller.state().isPreview).toBe(false);
		leave();
		expect(plans.every((plan) => plan.mode === "playing")).toBe(true);
		controller.holdPreview();
		close();
		await vi.advanceTimersByTimeAsync(READER_GRACE_MS);
		expect(controller.state().isPreview).toBe(true);
		expect(mode()).toBe("released");
	});

	it("a book opened from it goes on with what was tapped", async () => {
		const { controller, mode, plans } = setup();
		controller.set(byTap);
		const leave = controller.holdPreview();
		controller.start();
		await settle();
		controller.holdReader();
		leave();
		expect(mode()).toBe("playing");
		expect(plans.every((plan) => plan.mode === "playing")).toBe(true);
	});
});
