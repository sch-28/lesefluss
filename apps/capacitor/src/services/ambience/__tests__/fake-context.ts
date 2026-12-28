import { vi } from "vitest";

type ParamEvent = { time: number; value: number; isRamp: boolean };

/** An AudioParam's own timeline: `at` tells what it will be at any time. */
export class FakeParam {
	private events: ParamEvent[] = [];
	private base = 1;
	constructor(private readonly clock: () => number) {}
	at(time: number) {
		let from = { time: 0, value: this.base };
		for (const event of this.events) {
			if (event.time <= time) {
				from = event;
				continue;
			}
			if (!event.isRamp) break;
			const share = (time - from.time) / (event.time - from.time);
			return from.value + (event.value - from.value) * share;
		}
		return from.value;
	}
	get value() {
		return this.at(this.clock());
	}
	set value(next: number) {
		this.events = [];
		this.base = next;
	}
	cancelScheduledValues(time: number) {
		this.events = this.events.filter((event) => event.time < time);
	}
	setValueAtTime(value: number, time: number) {
		this.events.push({ time, value, isRamp: false });
	}
	linearRampToValueAtTime(value: number, time: number) {
		this.events.push({ time, value, isRamp: true });
	}
}

const node = () => ({ connect: vi.fn(), disconnect: vi.fn() });

/** Runs on the test's fake timers: `currentTime` is `Date.now()`. */
export function fakeContext(startState: AudioContextState = "running", startAllowed = true) {
	let isAllowed = startAllowed;
	const clock = () => Date.now() / 1000;
	const sources: Array<ReturnType<typeof makeSource>> = [];
	const gains: Array<ReturnType<typeof makeGain>> = [];
	const makeSource = () => {
		const source = {
			...node(),
			buffer: null as unknown,
			loop: false,
			loopStart: 0,
			loopEnd: 0,
			onended: null as (() => void) | null,
			start: vi.fn((when: number, _offset: number, duration?: number) => {
				if (duration === undefined) return;
				setTimeout(() => source.onended?.(), Math.ceil((when + duration - clock()) * 1000));
			}),
			stop: vi.fn(),
		};
		return source;
	};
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
