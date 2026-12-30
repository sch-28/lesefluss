import { vi } from "vitest";

type ParamEvent = { time: number; value: number; isRamp: boolean };

/** An AudioParam's own timeline: `at` tells what it will be at any time. */
export class FakeParam {
	private events: ParamEvent[] = [];
	private base = 1;
	private rendered: { time: number; value: number } | null = null;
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
	/** As in Chromium, what was last rendered: a change shows once the clock has moved on. */
	get value() {
		const now = this.clock();
		return this.rendered?.time === now ? this.rendered.value : this.at(now);
	}
	set value(next: number) {
		this.events = [];
		this.rendered = null;
		this.base = next;
	}
	private keepRendered() {
		this.rendered = { time: this.clock(), value: this.value };
	}
	cancelScheduledValues(time: number) {
		this.keepRendered();
		this.events = this.events.filter((event) => event.time < time);
	}
	setValueAtTime(value: number, time: number) {
		this.keepRendered();
		this.events.push({ time, value, isRamp: false });
	}
	linearRampToValueAtTime(value: number, time: number) {
		this.keepRendered();
		this.events.push({ time, value, isRamp: true });
	}
}

const node = () => ({ connect: vi.fn(), disconnect: vi.fn() });

/** Runs on the test's fake timers: `currentTime` is `Date.now()` less the time spent suspended. */
export function fakeContext(startState: AudioContextState = "running", startAllowed = true) {
	let isAllowed = startAllowed;
	let suspended = 0;
	let frozenAt: number | null = null;
	const clock = () => frozenAt ?? Date.now() / 1000 - suspended;
	const ends = new Map<() => void, { at: number; timer?: ReturnType<typeof setTimeout> }>();
	const arm = (end: () => void, at: number) => {
		const timer = setTimeout(
			() => {
				ends.delete(end);
				end();
			},
			Math.ceil((at - clock()) * 1000),
		);
		ends.set(end, { at, timer });
	};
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
				const end = () => source.onended?.();
				if (frozenAt === null) arm(end, when + duration);
				else ends.set(end, { at: when + duration });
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
			if (frozenAt === null) return;
			suspended = Date.now() / 1000 - frozenAt;
			frozenAt = null;
			for (const [end, { at }] of [...ends]) arm(end, at);
		}),
		suspend: vi.fn(async () => {
			context.state = "suspended";
			frozenAt ??= clock();
			for (const { timer } of ends.values()) clearTimeout(timer);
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
