import type { AmbienceLayerId } from "@lesefluss/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	AFTER_FADE_MS,
	ConnectionError,
	createAmbienceEngine,
	FADE_SECONDS,
	type LayerStatuses,
} from "../engine";
import type { AmbiencePlan } from "../plan";
import { AMBIENCE_SOUNDS } from "../sounds";

class FakeParam {
	private ramp: { from: number; to: number; at: number; end: number } | null = null;
	private held = 0;
	constructor(private readonly clock: () => number) {}
	get value() {
		if (!this.ramp) return this.held;
		const { from, to, at, end } = this.ramp;
		const done = Math.min(1, (this.clock() - at) / (end - at));
		return from + (to - from) * done;
	}
	set value(next: number) {
		this.ramp = null;
		this.held = next;
	}
	cancelScheduledValues() {}
	setValueAtTime(value: number) {
		this.value = value;
	}
	linearRampToValueAtTime(to: number, end: number) {
		this.ramp = { from: this.held, to, at: this.clock(), end };
	}
}

const node = () => ({ connect: vi.fn(), disconnect: vi.fn() });

function fakeContext(startState: AudioContextState = "running", startAllowed = true) {
	let isAllowed = startAllowed;
	const clock = () => Date.now() / 1000;
	const sources: Array<ReturnType<typeof makeSource>> = [];
	const gains: Array<ReturnType<typeof makeGain>> = [];
	const makeSource = () => ({
		...node(),
		buffer: null as unknown,
		loop: false,
		loopStart: 0,
		loopEnd: 0,
		start: vi.fn(),
		stop: vi.fn(),
	});
	const makeGain = () => ({ ...node(), gain: new FakeParam(clock) });
	const context = {
		state: startState,
		sampleRate: 1000,
		destination: {},
		get currentTime() {
			return clock();
		},
		createGain: () => {
			const gain = makeGain();
			gains.push(gain);
			return gain;
		},
		createDynamicsCompressor: () => ({
			...node(),
			threshold: { value: 0 },
			knee: { value: 0 },
			ratio: { value: 0 },
			attack: { value: 0 },
		}),
		createBufferSource: () => {
			const source = makeSource();
			sources.push(source);
			return source;
		},
		createBuffer: vi.fn(() => ({ copyToChannel: vi.fn() })),
		decodeAudioData: vi.fn(async (file: ArrayBuffer) => ({ decoded: file })),
		resume: vi.fn(async () => {
			if (!isAllowed) await new Promise(() => {});
			context.state = "running";
		}),
		suspend: vi.fn(async () => {
			context.state = "suspended";
		}),
		close: vi.fn(async () => {
			context.state = "closed";
		}),
	};
	return {
		context,
		allow: () => {
			isAllowed = true;
		},
		sources,
		gains,
		playing: () => sources.filter((s) => !s.stop.mock.calls.length),
	};
}

function setup({
	state,
	isAllowed,
	fetchFile = vi.fn(async () => new ArrayBuffer(8)),
}: {
	state?: AudioContextState;
	isAllowed?: boolean;
	fetchFile?: ReturnType<typeof vi.fn>;
} = {}) {
	const contexts: ReturnType<typeof fakeContext>[] = [];
	let statuses: LayerStatuses = {};
	let gesture: (() => void) | null = null;
	const engine = createAmbienceEngine({
		createContext: () => {
			const next = fakeContext(state, isAllowed);
			contexts.push(next);
			return next.context as unknown as AudioContext;
		},
		fetchFile: fetchFile as never,
		onGesture: (resume) => {
			gesture = resume;
			return () => {
				gesture = null;
			};
		},
		onStatus: (next) => {
			statuses = next;
		},
	});
	return {
		engine,
		fetchFile,
		contexts,
		audio: () => contexts[contexts.length - 1],
		statuses: () => statuses,
		tap: () => gesture?.(),
		isWaitingForTap: () => gesture !== null,
	};
}

const plan = (
	layers: Partial<Record<AmbienceLayerId, number>>,
	over: Partial<AmbiencePlan> = {},
): AmbiencePlan => ({
	mode: "playing",
	master: 0.5,
	layers: Object.entries(layers).map(([id, volume]) => ({ id: id as AmbienceLayerId, volume })),
	...over,
});
const settle = () => vi.advanceTimersByTimeAsync(0);
const afterFade = () => vi.advanceTimersByTimeAsync(AFTER_FADE_MS);

beforeEach(() => {
	vi.useFakeTimers();
	vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe("ambience engine", () => {
	it("loops a recording between its loop points and fades it in", async () => {
		const t = setup();
		t.engine.apply(plan({ rain: 0.6 }));
		expect(t.statuses()).toEqual({ rain: "loading" });
		await settle();
		const rain = AMBIENCE_SOUNDS.find((s) => s.id === "rain");
		const [source] = t.audio().sources;
		expect(source).toMatchObject({
			loop: true,
			loopStart: rain?.loopStart,
			loopEnd: rain?.loopEnd,
		});
		expect(source.start).toHaveBeenCalledWith(0, rain?.loopStart);
		expect(t.statuses()).toEqual({ rain: "playing" });
		const [master, layer] = t.audio().gains;
		expect(layer.gain.value).toBe(0);
		await vi.advanceTimersByTimeAsync((FADE_SECONDS * 1000) / 2);
		expect(layer.gain.value).toBeCloseTo(0.3, 1);
		await afterFade();
		expect(layer.gain.value).toBeCloseTo(0.6);
		expect(master.gain.value).toBeCloseTo(0.5);
	});

	it("fades a removed layer out before it lets go of its sound", async () => {
		const t = setup();
		t.engine.apply(plan({ rain: 0.6, cafe: 0.4 }));
		await settle();
		await afterFade();
		t.engine.apply(plan({ cafe: 0.4 }));
		const rain = t.audio().sources[0];
		expect(rain.stop).not.toHaveBeenCalled();
		await afterFade();
		expect(t.audio().gains[1].gain.value).toBe(0);
		expect(rain.stop).toHaveBeenCalled();
		expect(rain.disconnect).toHaveBeenCalled();
		expect(t.audio().playing()).toHaveLength(1);
	});

	it("changes a volume without a restart", async () => {
		const t = setup();
		t.engine.apply(plan({ rain: 0.6 }));
		await settle();
		t.engine.apply(plan({ rain: 0.2 }));
		await afterFade();
		expect(t.audio().gains[1].gain.value).toBeCloseTo(0.2);
		t.engine.apply({ ...plan({ rain: 0.2 }), master: 0.3 });
		await afterFade();
		expect(t.audio().gains[0].gain.value).toBeCloseTo(0.3);
		expect(t.audio().gains[1].gain.value).toBeCloseTo(0.2);
		expect(t.fetchFile).toHaveBeenCalledTimes(1);
		expect(t.audio().sources).toHaveLength(1);
	});

	it("a layer back during its fade-out carries on", async () => {
		const t = setup();
		t.engine.apply(plan({ rain: 0.6, cafe: 0.4 }));
		await settle();
		await afterFade();
		t.engine.apply(plan({ cafe: 0.4 }));
		await vi.advanceTimersByTimeAsync(100);
		t.engine.apply(plan({ rain: 0.6, cafe: 0.4 }));
		await vi.advanceTimersByTimeAsync(2 * AFTER_FADE_MS);
		expect(t.audio().sources[0].stop).not.toHaveBeenCalled();
		expect(t.audio().gains[1].gain.value).toBeCloseTo(0.6);
		expect(t.fetchFile).toHaveBeenCalledTimes(2);
	});

	it("held: fades out, then suspends, and goes on with the same sources", async () => {
		const t = setup();
		t.engine.apply(plan({ rain: 0.6 }));
		await settle();
		await afterFade();
		t.engine.apply(plan({ rain: 0.6 }, { mode: "held" }));
		expect(t.audio().context.suspend).not.toHaveBeenCalled();
		await afterFade();
		expect(t.audio().gains[0].gain.value).toBe(0);
		expect(t.audio().context.suspend).toHaveBeenCalledTimes(1);
		t.engine.apply(plan({ rain: 0.6 }));
		await afterFade();
		expect(t.audio().context.state).toBe("running");
		expect(t.audio().gains[0].gain.value).toBeCloseTo(0.5);
		expect(t.contexts).toHaveLength(1);
		expect(t.audio().sources).toHaveLength(1);
	});

	it("a return during the fade-out is not suspended late", async () => {
		const t = setup();
		t.engine.apply(plan({ rain: 0.6 }));
		await settle();
		t.engine.apply(plan({ rain: 0.6 }, { mode: "held" }));
		await vi.advanceTimersByTimeAsync(100);
		t.engine.apply(plan({ rain: 0.6 }));
		await vi.advanceTimersByTimeAsync(5 * AFTER_FADE_MS);
		expect(t.audio().context.suspend).not.toHaveBeenCalled();
		expect(t.audio().sources[0].stop).not.toHaveBeenCalled();
	});

	it("released: closes the audio, also from held, and starts afresh later", async () => {
		const t = setup();
		t.engine.apply(plan({ rain: 0.6 }));
		await settle();
		t.engine.apply(plan({ rain: 0.6 }, { mode: "held" }));
		await afterFade();
		t.engine.apply(plan({ rain: 0.6 }, { mode: "released" }));
		await afterFade();
		expect(t.contexts[0].context.close).toHaveBeenCalled();
		expect(t.contexts[0].playing()).toHaveLength(0);
		expect(t.statuses()).toEqual({});
		t.engine.apply(plan({ rain: 0.6 }));
		await settle();
		expect(t.contexts).toHaveLength(2);
		expect(t.statuses()).toEqual({ rain: "playing" });
	});

	it("a return while the suspend is still under way resumes", async () => {
		const t = setup();
		t.engine.apply(plan({ rain: 0.6 }));
		await settle();
		const { context } = t.audio();
		context.suspend.mockImplementationOnce(async () => {});
		t.engine.apply(plan({ rain: 0.6 }, { mode: "held" }));
		await afterFade();
		context.resume.mockClear();
		t.engine.apply(plan({ rain: 0.6 }));
		expect(context.resume).toHaveBeenCalledTimes(1);
	});

	it("opens no audio for a plan that does not play", async () => {
		const t = setup();
		t.engine.apply(plan({ rain: 0.6 }, { mode: "held" }));
		t.engine.apply(plan({ rain: 0.6 }, { mode: "released" }));
		await afterFade();
		expect(t.contexts).toHaveLength(0);
	});

	it("a sound that arrives after its layer left is not started", async () => {
		const t = setup();
		t.engine.apply(plan({ rain: 0.6, cafe: 0.4 }));
		t.engine.apply(plan({ cafe: 0.4 }));
		await settle();
		expect(t.audio().sources).toHaveLength(1);
		expect(t.statuses()).toEqual({ cafe: "playing" });
	});

	it("reports a failed load, plays the others, and tries again on retry", async () => {
		const fetchFile = vi.fn(async (url: string) => {
			if (url.includes("train")) throw new ConnectionError("offline");
			return new ArrayBuffer(8);
		});
		const t = setup({ fetchFile });
		t.engine.apply(plan({ rain: 0.6, train: 0.4 }));
		await settle();
		expect(t.statuses()).toEqual({ rain: "playing", train: "needs-connection" });
		fetchFile.mockImplementation(async () => new ArrayBuffer(8));
		t.engine.retry();
		await settle();
		expect(t.statuses()).toEqual({ rain: "playing", train: "playing" });
		expect(t.audio().playing()).toHaveLength(2);
	});

	it("reports a file that does not decode", async () => {
		const t = setup();
		t.engine.apply(plan({ rain: 0.6 }));
		t.audio().context.decodeAudioData.mockRejectedValueOnce(new Error("bad file"));
		await settle();
		expect(t.statuses()).toEqual({ rain: "failed" });
	});

	it("makes noise without a request", async () => {
		const t = setup();
		t.engine.apply(plan({ "brown-noise": 0.6 }));
		await settle();
		expect(t.statuses()).toEqual({ "brown-noise": "playing" });
		expect(t.audio().context.createBuffer).toHaveBeenCalled();
		expect(t.fetchFile).not.toHaveBeenCalled();
	});

	it("a page not yet allowed to sound goes on at the next tap, unless it is held by then", async () => {
		const t = setup({ state: "suspended", isAllowed: false });
		t.engine.apply(plan({ rain: 0.6 }));
		await settle();
		t.tap();
		await settle();
		expect(t.isWaitingForTap(), "a key that is no gesture").toBe(true);
		t.audio().allow();
		t.tap();
		await settle();
		expect(t.audio().context.state).toBe("running");
		expect(t.isWaitingForTap()).toBe(false);
		const held = setup({ state: "suspended", isAllowed: false });
		held.engine.apply(plan({ rain: 0.6 }));
		held.engine.apply(plan({ rain: 0.6 }, { mode: "held" }));
		expect(held.isWaitingForTap()).toBe(false);
	});
});
