import { parseAmbienceMix, SAVED_MIX_LIMIT, SAVED_MIX_NAME_MAX } from "@lesefluss/core";
import { act, useSyncExternalStore } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AmbienceState } from "@/services/ambience/controller";
import type { PianoPiece } from "@/services/ambience/pieces";
import type { SavedMix } from "@/services/db/queries/saved-mixes";
import { click, render } from "@/test/render";

const row = vi.hoisted(() => ({
	listeners: new Set<() => void>(),
	settings: { ambienceMix: null as string | null, ambienceOn: true, ambienceAutoStart: true },
	audio: null as unknown as AmbienceState,
	writes: [] as [string, unknown][],
	previews: [] as unknown[],
	saved: [] as SavedMix[],
	trash: [] as SavedMix[],
	isBroken: false,
	isPending: false,
	areSettingsPending: false,
	isPianoAwaited: false,
	hasPieces: false,
	retries: 0,
}));
const emit = () => {
	for (const listener of row.listeners) listener();
};
const subscribe = (listener: () => void) => {
	row.listeners.add(listener);
	return () => void row.listeners.delete(listener);
};

vi.mock("@/services/db/hooks", () => ({
	queryHooks: {
		useSettings: () => ({ data: useSyncExternalStore(subscribe, () => row.settings) }),
		useSavedMixes: () => ({
			data: useSyncExternalStore(subscribe, () => row.saved),
			isPending: useSyncExternalStore(subscribe, () => row.isPending),
			isSuccess: !row.isPending,
		}),
		useSavedMixMutations: () => {
			const write = (next: SavedMix[]) => {
				if (row.isBroken) throw new Error("disk full");
				row.saved = next;
				emit();
			};
			return {
				add: { mutateAsync: async (mix: SavedMix) => write([mix, ...row.saved]) },
				rename: {
					mutateAsync: async ({ id, name }: { id: string; name: string }) =>
						write(row.saved.map((mix) => (mix.id === id ? { ...mix, name } : mix))),
				},
				update: {
					mutateAsync: async ({ id, mix }: { id: string; mix: SavedMix["mix"] }) =>
						write(row.saved.map((own) => (own.id === id ? { ...own, mix } : own))),
				},
				setDeleted: {
					mutateAsync: async ({ id, deleted }: { id: string; deleted: boolean }) => {
						if (deleted) row.trash = row.saved.filter((mix) => mix.id === id);
						write(
							deleted ? row.saved.filter((mix) => mix.id !== id) : [...row.saved, ...row.trash],
						);
					},
				},
			};
		},
	},
}));
vi.mock("@/hooks/use-auto-save-settings", () => ({
	useAutoSaveSettings: () => ({
		isPending: useSyncExternalStore(subscribe, () => row.areSettingsPending),
		updateSetting: (key: string, value: unknown) => {
			row.writes.push([key, value]);
			row.settings = { ...row.settings, [key]: value };
			emit();
		},
		replaceAll: async (patch: object) => {
			row.writes.push(...Object.entries(patch));
			row.settings = { ...row.settings, ...patch };
			emit();
		},
	}),
}));
vi.mock("@/services/ambience/music", async (original) => {
	const music = await original<typeof import("@/services/ambience/music")>();
	return {
		...music,
		subscribeMusic: (listener: () => void) => {
			const ends = [subscribe(listener), music.subscribeMusic(listener)];
			return () => {
				for (const end of ends) end();
			};
		},
		isAwaitingPiece: () => row.isPianoAwaited,
		hasAwaitedPiece: () => row.isPianoAwaited && row.hasPieces,
		stopAwaitingPiece: () => {
			row.isPianoAwaited = false;
			emit();
		},
	};
});
vi.mock("@/services/ambience/ambience", () => {
	const setStarted = (isStarted: boolean) => {
		row.audio = { ...row.audio, isStarted, kept: null };
		emit();
	};
	return {
		ambience: {
			subscribe,
			state: () => row.audio,
			preview: (mix: unknown) => row.previews.push(mix),
			start: () => setStarted(true),
			stop: () => setStarted(false),
			retry: () => void row.retries++,
		},
	};
});

const toast = vi.hoisted(() => vi.fn<(text: string, options?: ToastOptions) => void>());
type ToastOptions = { action?: { label: string; onClick: () => void } };
vi.mock("../../toast", () => ({ toast: { success: toast, error: toast, info: toast } }));

const { AmbienceMixer } = await import("../ambience-mixer");
const { useAmbienceMix } = await import("../use-ambience-mix");
const { MixerStatus } = await import("../mixer-status");
const { StartStopButton } = await import("../start-stop-button");
const Mixer = () => {
	const mixer = useAmbienceMix();
	return (
		<>
			<StartStopButton mixer={mixer} />
			<AmbienceMixer mixer={mixer} />
			<MixerStatus mixer={mixer} />
		</>
	);
};

const stored = () => parseAmbienceMix(row.settings.ambienceMix);
const store = (layers: Record<string, number>) => {
	row.settings.ambienceMix = JSON.stringify({ master: 0.5, layers });
};
const SILENT: AmbienceState = {
	statuses: {},
	isVoiceOn: false,
	isSessionPaused: false,
	piano: { piece: null, failed: [] },
	isWaitingForTap: false,
	isStarted: false,
	isPreview: false,
	kept: null,
};
const report = (statuses: AmbienceState["statuses"], isVoiceOn = false) =>
	act(async () => {
		row.audio = { ...SILENT, statuses, isVoiceOn };
		emit();
	});
const sliderOf = (container: HTMLElement, name: string) => {
	const slider = container.querySelector<HTMLElement>(`[role=slider][aria-label="${name}"]`);
	if (!slider) throw new Error(`no slider ${name}`);
	return slider;
};
const note = (container: HTMLElement) => container.querySelector("[role=status]")?.textContent;
const status = (container: HTMLElement) =>
	container.querySelector("[data-mixer-status][role=status]")?.textContent;
const askForPiano = () =>
	act(async () => {
		row.isPianoAwaited = true;
		emit();
	});
const pieceStored = () =>
	act(async () => {
		row.hasPieces = true;
		emit();
	});
const pianoArrives = async () => {
	await askForPiano();
	await pieceStored();
};
const heard = (over: Partial<AmbienceState>) =>
	act(async () => {
		row.audio = { ...SILENT, ...over };
		emit();
	});

beforeEach(() => {
	row.settings = { ambienceMix: null, ambienceOn: true, ambienceAutoStart: true };
	row.audio = SILENT;
	row.writes = [];
	row.previews = [];
	row.saved = [];
	row.isBroken = false;
	row.isPending = false;
	row.isPianoAwaited = false;
	row.hasPieces = false;
	toast.mockClear();
});

describe("ambience mixer", () => {
	it("adds a sound at half volume and takes it out from its row", async () => {
		const view = await render(<Mixer />);
		expect(view.text()).toContain("Your mix is empty.");
		await click(view.getButton("Rain"));
		expect(stored().layers).toEqual({ rain: 0.5 });
		expect(view.getButton("Rain").getAttribute("aria-pressed")).toBe("true");
		expect(sliderOf(view.container, "Rain volume").getAttribute("aria-valuetext")).toBe("50%");
		await click(view.getButton("Turn off Rain"));
		expect(stored().layers).toEqual({});
	});

	it("is heard while a slider moves and saved once when it is let go", async () => {
		store({ rain: 0.5 });
		const view = await render(<Mixer />);
		const slider = sliderOf(view.container, "Rain volume");
		await act(async () => {
			slider.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
		});
		expect(row.previews).toEqual([{ master: 0.5, layers: { rain: 0.55 } }]);
		expect(row.writes.filter(([key]) => key === "ambienceMix")).toHaveLength(1);
		expect(stored().layers).toEqual({ rain: 0.55 });

		await act(async () => {
			sliderOf(view.container, "Volume").dispatchEvent(
				new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
			);
		});
		expect(row.previews.at(-1)).toEqual({ master: 0.55, layers: { rain: 0.55 } });
		expect(stored()).toEqual({ master: 0.55, layers: { rain: 0.55 } });
	});

	it("shows a mix that arrives from another device after a key step", async () => {
		store({ rain: 0.5 });
		const view = await render(<Mixer />);
		const slider = sliderOf(view.container, "Rain volume");
		await act(async () => {
			slider.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
		});
		await act(async () => {
			row.settings = { ...row.settings, ambienceMix: '{"master":0.5,"layers":{"cafe":0.3}}' };
			emit();
		});
		expect(sliderOf(view.container, "Café volume").getAttribute("aria-valuetext")).toBe("30%");
	});

	it("a starter mix replaces the sounds and keeps the volume", async () => {
		row.settings.ambienceMix = JSON.stringify({ master: 0.8, layers: { train: 0.4 } });
		const view = await render(<Mixer />);
		await click(view.getButton("Rainy café"));
		expect(stored()).toEqual({ master: 0.8, layers: { rain: 0.55, cafe: 0.35 } });
		expect(view.getButton("Rainy café").getAttribute("aria-pressed")).toBe("true");
	});

	it("with five recordings on, offers only noise and says why", async () => {
		store({ rain: 0.5, wind: 0.5, waves: 0.5, birds: 0.5, cafe: 0.5 });
		const view = await render(<Mixer />);
		expect(view.text()).toContain("5 of 5");
		expect(view.getButton("Train").disabled).toBe(true);
		expect(view.getButton("Rain").disabled).toBe(false);
		expect(view.getButton("Pink").disabled).toBe(false);
		const reason = view.container.querySelector("[role=status]");
		expect(reason?.textContent).toContain("Turn one off to add another");
		expect(view.getButton("Train").getAttribute("aria-describedby")).toBe(reason?.id);
		await report({ rain: "failed" });
		expect(note(view.container)).toMatch(/Turn one off to add another.*Rain couldn't load\.$/);
	});

	it("counts five recordings beside the piano, which takes no place", async () => {
		store({ rain: 0.5, wind: 0.5, waves: 0.5, birds: 0.5, piano: 0.5 });
		const view = await render(<Mixer />);
		expect(view.text()).toContain("4 of 5");
		expect(view.getButton("Train").disabled).toBe(false);
		await click(view.getButton("Train"));
		expect(view.text()).toContain("5 of 5");
		expect(view.getButton("Café").disabled).toBe(true);
	});

	it.each([
		"not-downloaded",
		"failed",
		"needs-connection",
	] as const)("a piano just added stays in the mix when it is %s", async (status) => {
		let mixer!: ReturnType<typeof useAmbienceMix>;
		const Probe = () => {
			mixer = useAmbienceMix();
			return null;
		};
		await render(<Probe />);
		await act(async () => mixer.toggleLayer("piano"));
		await report({ piano: status });
		expect(stored().layers).toEqual({ piano: 0.5 });
	});

	it("alone in the mix the piano starts, stops, is saved and leaves the mix empty", async () => {
		store({ piano: 0.5 });
		const view = await render(<Mixer />);
		await click(view.getButton("Stop ambient sound"));
		expect(row.settings.ambienceOn).toBe(false);
		await click(view.getButton("Start ambient sound"));
		expect(row.settings.ambienceOn).toBe(true);
		await click(view.getButton("Save mix"));
		expect(field().value).toBe("Piano");
		await press("Save");
		expect(row.saved).toMatchObject([{ name: "Piano", mix: { layers: { piano: 0.5 } } }]);
		await click(view.getButton("Turn off Piano"));
		expect(view.text()).toContain("Your mix is empty.");
		expect(row.settings.ambienceOn).toBe(false);
	});

	it("names the piano's piece only while it is heard, and a retry keeps the piano's volume", async () => {
		store({ piano: 0.2 });
		let mixer!: ReturnType<typeof useAmbienceMix>;
		const Probe = () => {
			mixer = useAmbienceMix();
			return null;
		};
		await render(<Probe />);
		const piece = { id: "aria" } as PianoPiece;
		const play = (isVoiceOn: boolean) =>
			act(async () => {
				row.audio = {
					...SILENT,
					statuses: { piano: "playing" },
					isVoiceOn,
					piano: { piece, failed: [] },
				};
				emit();
			});
		await play(false);
		expect(mixer.playingPiece).toBe(piece);
		await play(true);
		expect(mixer.playingPiece).toBeNull();
		await play(false);
		await act(async () => mixer.saveMaster(0));
		expect(mixer.playingPiece).toBeNull();
		await act(async () => mixer.saveMaster(0.5));
		await act(async () => mixer.stop());
		expect(mixer.playingPiece).toBeNull();
		await pianoArrives();
		expect(mixer.isRunning).toBe(false);
		await act(async () => mixer.start());
		expect(mixer.playingPiece).toBe(piece);
		expect(stored().layers).toEqual({ piano: 0.2 });
	});

	it("a tapped sound that cannot load is out of the mix again, with the reason", async () => {
		const view = await render(<Mixer />);
		await click(view.getButton("Train"));
		await report({ train: "loading" });
		expect(view.getButton("Train").getAttribute("aria-busy")).toBe("true");
		await report({ train: "needs-connection" });
		expect(stored().layers).toEqual({});
		await report({});
		expect(view.getButton("Train").getAttribute("aria-pressed")).toBe("false");
		expect(note(view.container)).toBe("Train needs a connection the first time.");
		await click(view.getButton("Train"));
		await report({ train: "playing" });
		expect(stored().layers).toEqual({ train: 0.5 });
		expect(note(view.container)).toBe("");
	});

	it("with five on, the reason is the cap, not a sound refused before", async () => {
		store({ rain: 0.5, wind: 0.5, waves: 0.5, birds: 0.5 });
		const view = await render(<Mixer />);
		await click(view.getButton("Train"));
		await report({ train: "failed" });
		await report({});
		expect(note(view.container)).toBe("Train couldn't load. Tap it to try again.");
		await click(view.getButton("Crickets"));
		expect(note(view.container)).toContain("Turn one off to add another");
	});

	it("a sound of the saved mix that cannot load keeps its place", async () => {
		store({ train: 0.5 });
		const view = await render(<Mixer />);
		await report({ train: "failed" });
		expect(row.writes).toEqual([]);
		expect(note(view.container)).toBe("Train couldn't load.");
	});

	it("claims nothing plays: with a book closed it is the mix, and a failed sound says so on its row", async () => {
		store({ rain: 0.5, wind: 0.5, waves: 0.5, birds: 0.5, cafe: 0.5 });
		const view = await render(<Mixer />);
		expect(view.text()).toContain("In your mix5 of 5");
		expect(view.container.querySelector("[data-mixer]")?.textContent).not.toMatch(/playing/i);
		await report({
			rain: "failed",
			wind: "needs-connection",
			waves: "failed",
			birds: "failed",
			cafe: "playing",
		});
		expect(view.container.querySelector("[data-mixer]")?.textContent).not.toMatch(/playing/i);
		const rowOf = (name: string) => view.getButton(`Turn off ${name}`).closest("li")?.textContent;
		expect(rowOf("Rain")).toContain("Couldn't load");
		expect(rowOf("Wind")).toContain("Needs a connection");
		expect(rowOf("Café")).toBe("Café50%");
	});

	it("names the failing sound tapped last, also one out of the mix again", async () => {
		store({ rain: 0.5, wind: 0.5 });
		const view = await render(<Mixer />);
		await report({ rain: "failed", wind: "failed" });
		expect(note(view.container)).toBe("Rain couldn't load.");
		await click(view.getButton("Train"));
		await report({ rain: "failed", wind: "failed", train: "failed" });
		await report({ rain: "failed", wind: "failed" });
		expect(note(view.container)).toBe("Train couldn't load. Tap it to try again.");
		await click(view.getButton("Café"));
		await report({ rain: "failed", wind: "failed", cafe: "playing" });
		expect(note(view.container)).toBe("Train couldn't load. Tap it to try again.");
	});

	it("names a noise that cannot load while the mix is full of recordings", async () => {
		store({ rain: 0.5, wind: 0.5, waves: 0.5, birds: 0.5, cafe: 0.5 });
		const view = await render(<Mixer />);
		await click(view.getButton("Pink"));
		await report({ "pink-noise": "failed" });
		await report({});
		expect(note(view.container)).toContain("Pink noise couldn't load. Tap it to try again.");
	});

	it("a sound out of the mix is not offered again under read-aloud", async () => {
		store({ rain: 0.5 });
		const view = await render(<Mixer />);
		await report({ train: "failed" }, true);
		expect(note(view.container)).toBe("");
	});
});

const field = () => {
	const input = document.querySelector<HTMLInputElement>('input[aria-label="Mix name"]');
	if (!input) throw new Error("no name field");
	return input;
};
const typeName = (value: string) =>
	act(async () => {
		Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field(), value);
		field().dispatchEvent(new Event("input", { bubbles: true }));
	});
const pressed = (button: HTMLElement) => button.getAttribute("aria-pressed");
const saved = (name: string, over: Partial<SavedMix> = {}): SavedMix => ({
	id: name,
	name,
	mix: { master: 0.2, layers: { train: 0.4, whales: 0.1 } },
	...over,
});
const press = (label: string) => {
	const found = [...document.querySelectorAll<HTMLElement>("button, [role=menuitem]")].find(
		(el) => el.textContent?.trim() === label,
	);
	if (!found) throw new Error(`no ${label}`);
	return click(found);
};

describe("saved mixes", () => {
	it("saves the current mix under a name, before the starter mixes", async () => {
		row.settings.ambienceMix = '{"master":0.8,"layers":{"rain":0.3,"cafe":0.6,"whales":0.2}}';
		const view = await render(<Mixer />);
		await click(view.getButton("Save mix"));
		expect(field().value).toBe("Café · Rain");
		await typeName("Deep focus");
		expect(document.querySelector("form [role=alert]")?.textContent).toBe(
			"This name is taken, so a number is added.",
		);
		await press("Save");
		expect(row.saved).toMatchObject([
			{
				name: "Deep focus (2)",
				mix: { master: 0.8, layers: { rain: 0.3, cafe: 0.6, whales: 0.2 } },
			},
		]);
		const chip = view.getButton("Deep focus (2)");
		expect(pressed(chip)).toBe("true");
		expect(chip.compareDocumentPosition(view.getButton("Rainy café"))).toBe(4);
	});

	it("stays hidden behind a spinner until the saved mixes are known, so no row moves in", async () => {
		row.isPending = true;
		const view = await render(<Mixer />);
		const mixer = view.container.querySelector("[data-mixer]");
		expect(mixer?.classList).toContain("invisible");
		expect(view.container.querySelector("[aria-label=Loading]")?.classList).toContain("visible");
		await act(async () => {
			row.isPending = false;
			emit();
		});
		expect(mixer?.classList).not.toContain("invisible");
		expect(view.container.querySelector("[aria-label=Loading]")).toBeNull();
	});

	it("a tap makes the mix and its volume the current ones, unknown sounds included", async () => {
		row.saved = [saved("Night train")];
		store({ rain: 0.5 });
		const view = await render(<Mixer />);
		const chip = view.getButton("Night train");
		expect(pressed(chip)).toBe("false");
		await click(chip);
		expect(stored()).toEqual({ master: 0.2, layers: { train: 0.4, whales: 0.1 } });
		expect(pressed(chip)).toBe("true");
	});

	it("renames from the menu, and a delete can be undone", async () => {
		row.saved = [saved("Night train")];
		const view = await render(<Mixer />);
		await click(view.getButton("More for Night train"));
		await press("Rename");
		const hint = () => document.querySelector("form [role=alert]")?.textContent;
		expect(hint()).toBe("");
		await typeName("campfire");
		expect(hint()).toContain("a number is added");
		await typeName("Sleeper");
		expect(hint()).toBe("");
		await act(async () => field().form?.requestSubmit());
		expect(view.queryButton("Night train")).toBeNull();
		await click(view.getButton("More for Sleeper"));
		await press("Delete");
		expect(view.queryButton("Sleeper")).toBeNull();
		const [text, options] = toast.mock.calls.at(-1) ?? [];
		expect(text).toBe('Deleted "Sleeper"');
		await act(async () => options?.action?.onClick());
		expect(view.queryButton("Sleeper")).not.toBeNull();
	});

	it("says why a name or one more mix is refused, and when saving fails", async () => {
		store({ rain: 0.5 });
		const view = await render(<Mixer />);
		const problem = () => document.querySelector("form [role=alert]")?.textContent;
		await click(view.getButton("Save mix"));
		await typeName("  ");
		expect(problem()).toBe("Enter a name.");
		await typeName("x".repeat(SAVED_MIX_NAME_MAX + 1));
		expect(problem()).toContain(`at most ${SAVED_MIX_NAME_MAX} characters`);
		row.isBroken = true;
		await typeName("Fine");
		await press("Save");
		expect(toast).toHaveBeenCalledWith("The mix could not be saved.");

		await act(async () => {
			row.saved = Array.from({ length: SAVED_MIX_LIMIT }, (_, i) => saved(`Mix ${i}`));
			emit();
		});
		await click(view.getButton("Save mix"));
		expect(toast.mock.lastCall?.[0]).toContain("Delete one to save another.");
	});

	it("the hidden name in a mix's menu button is clipped by the row, not laid out on the page", async () => {
		row.saved = [saved("Night train")];
		const view = await render(<Mixer />);
		const menu = view.getButton("More for Night train");
		expect(menu.querySelector(".sr-only")?.parentElement).toBe(menu);
		expect(menu.classList).toContain("relative");
	});

	it("offers no saving while nothing plays", async () => {
		const view = await render(<Mixer />);
		expect(view.getButton("Save mix").disabled).toBe(true);
	});
});

describe("a chip stays under the pointer", () => {
	const ROW = 44;
	const VIEW = 300;
	/** Chips below the list and, outside `max`, nothing to scroll: the geometry happy-dom has none of. */
	async function mount(other: number) {
		const view = await render(
			<div style={{ overflowY: "auto" }}>
				<Mixer />
			</div>,
		);
		const scroller = view.container.firstElementChild as HTMLElement;
		const mixer = scroller.querySelector<HTMLElement>("[data-mixer]");
		const list = scroller.querySelector("ul")?.parentElement;
		if (!mixer || !list) throw new Error("no list");
		const rows = () => Math.max(1, list.querySelectorAll("li").length) * ROW;
		const listHeight = () => Math.max(rows(), Number.parseFloat(list.style.minHeight) || 0);
		const room = () => Number(/(\d+)px/.exec(mixer.style.paddingBottom)?.[1] ?? 0);
		const max = () => Math.max(0, listHeight() + other + room() - VIEW);
		let top = 0;
		Object.defineProperties(scroller, {
			clientHeight: { get: () => VIEW },
			scrollHeight: { get: () => max() + VIEW },
			scrollTop: {
				get: () => Math.min(top, max()),
				set: (next: number) => {
					top = Math.max(0, Math.min(next, max()));
				},
			},
		});
		return { view, scroller, chipTop: () => listHeight() - scroller.scrollTop };
	}
	beforeEach(() => {
		vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (
			this: HTMLElement,
		) {
			return Math.max(1, this.querySelectorAll("li").length) * ROW;
		});
		return () => void vi.restoreAllMocks();
	});

	for (const [content, other] of [
		["long", 900],
		["shorter than the window", 100],
	] as const) {
		it(`with ${content} content, while sounds are added, removed and refused`, async () => {
			store({ rain: 0.5, wind: 0.5, waves: 0.5 });
			const { view, scroller, chipTop } = await mount(other);
			for (const scrolled of [0, 20, 200]) {
				scroller.scrollTop = scrolled;
				const before = chipTop();
				for (const name of ["Rain", "Rain", "Train", "Train", "Wind", "Waves", "Wind", "Waves"]) {
					await click(view.getButton(name));
					expect(chipTop(), `${name} at ${scrolled}`).toBe(before);
				}
				await click(view.getButton("Café"));
				await report({ cafe: "failed" });
				await report({});
				expect(chipTop()).toBe(before);
			}
		});
	}

	it("a mix gives back the height the list kept", async () => {
		store({ rain: 0.5, wind: 0.5, waves: 0.5 });
		const { view, chipTop } = await mount(900);
		await click(view.getButton("Rain"));
		expect(chipTop()).toBe(3 * ROW);
		await click(view.getButton("Rainy café"));
		expect(chipTop()).toBe(2 * ROW);
		await click(view.getButton("Deep focus"));
		expect(chipTop()).toBe(ROW);
	});

	it.each([
		["a mix as tall as the shown rows", "Deep focus"],
		["the last row's own button", "Turn off Waves"],
	])("%s closes the gap and drops the room below", async (_, button) => {
		store({ rain: 0.5, wind: 0.5, waves: 0.5 });
		const { view, chipTop } = await mount(100);
		await click(view.getButton("Rain"));
		await click(view.getButton("Wind"));
		expect(chipTop()).toBe(3 * ROW);
		await click(view.getButton(button));
		expect(chipTop()).toBe(ROW);
		expect(view.container.querySelector<HTMLElement>("[data-mixer]")?.style.paddingBottom).toBe("");
	});
});

describe("mixer details", () => {
	it("turning a sound off moves focus to the next row, and from the last one to its chip", async () => {
		store({ rain: 0.5, wind: 0.5 });
		const view = await render(<Mixer />);
		await click(view.getButton("Turn off Rain"));
		expect(document.activeElement).toBe(view.getButton("Turn off Wind"));
		await click(view.getButton("Turn off Wind"));
		expect(document.activeElement).toBe(view.getButton("Wind"));
	});

	it("counts recordings, and says that noise plays besides them", async () => {
		store({ rain: 0.5, "pink-noise": 0.5 });
		const view = await render(<Mixer />);
		expect(view.text()).toContain("1 of 5 + noise");
	});
});

describe("start and stop", () => {
	const START = "Start ambient sound";
	const STOP = "Stop ambient sound";
	const stopWith = (layers: Record<string, number>) => {
		store(layers);
		row.settings.ambienceOn = false;
	};

	it("one button starts and stops, names the tap and the state, and leaves the mix alone", async () => {
		stopWith({ rain: 0.5, cafe: 0.3 });
		const { ambienceMix } = row.settings;
		const view = await render(<Mixer />);
		expect(view.container.querySelector("[role=switch]")).toBeNull();
		expect(view.getButton(START).getAttribute("aria-description")).toBe("Stopped");
		await click(view.getButton(START));
		expect(row.settings).toMatchObject({ ambienceMix, ambienceOn: true });
		expect(view.queryButton(START)).toBeNull();
		expect(view.getButton(STOP).getAttribute("aria-description")).toBe("Started");
		await click(view.getButton(STOP));
		expect(row.settings).toMatchObject({ ambienceMix, ambienceOn: false });
		expect(view.queryButton(START)).not.toBeNull();
	});

	it.each([
		["a sound", "Train", { rain: 0.5, train: 0.5 }],
		["a starter mix", "Rainy café", { rain: 0.55, cafe: 0.35 }],
		["a saved mix", "Night train", { train: 0.4, whales: 0.1 }],
	])("while stopped, a tap on %s takes it and starts", async (_, name, layers) => {
		stopWith({ rain: 0.5 });
		row.saved = [saved("Night train")];
		const view = await render(<Mixer />);
		await click(view.getButton(name));
		expect(stored().layers).toEqual(layers);
		expect(row.settings.ambienceOn).toBe(true);
		expect(view.queryButton(STOP)).not.toBeNull();
	});

	it("while stopped, a volume and a sound taken out change the mix without starting it", async () => {
		stopWith({ rain: 0.5, cafe: 0.3 });
		const view = await render(<Mixer />);
		expect(view.container.querySelector("[inert]")).toBeNull();
		await act(async () => {
			sliderOf(view.container, "Rain volume").dispatchEvent(
				new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
			);
		});
		await click(view.getButton("Turn off Café"));
		expect(stored().layers).toEqual({ rain: 0.55 });
		expect(row.settings.ambienceOn).toBe(false);
	});

	it("with nothing in the mix, Start asks for a sound, which then starts", async () => {
		stopWith({});
		const view = await render(<Mixer />);
		expect(note(view.container)).toBe("");
		await click(view.getButton(START));
		expect(row.settings.ambienceOn).toBe(false);
		expect(note(view.container)).toBe("Pick a mix or a sound to start.");
		await click(view.getButton("Rain"));
		expect(note(view.container)).toBe("");
		expect(view.queryButton(STOP)).not.toBeNull();
	});

	it("stops with its last sound, so a mix synced later does not start on its own", async () => {
		store({ rain: 0.5 });
		const view = await render(<Mixer />);
		await click(view.getButton("Turn off Rain"));
		expect(row.settings.ambienceOn).toBe(false);
		expect(view.queryButton(START)).not.toBeNull();
	});

	it("an empty mix never counts as started, whatever is stored", async () => {
		const view = await render(<Mixer />);
		expect(view.queryButton(START)).not.toBeNull();
		expect(view.queryButton(STOP)).toBeNull();
	});
});

describe("the status line", () => {
	const playing = { isStarted: true, statuses: { rain: "playing" } } as const;

	it.each<[string, Partial<AmbienceState>]>([
		["Playing", playing],
		["Silent until you close Listen", { ...playing, isVoiceOn: true }],
		["Silent while reading is paused", { ...playing, isSessionPaused: true }],
		["Silent until you tap anywhere", { ...playing, isWaitingForTap: true }],
		["Loading", { isStarted: true, statuses: { rain: "loading" } }],
		["Silent: needs a connection", { isStarted: true, statuses: { rain: "needs-connection" } }],
		["Silent: couldn't load", { isStarted: true, statuses: { rain: "failed" } }],
		["Starts with your next book", { isPreview: true }],
	])("says %s", async (text, state) => {
		store({ rain: 0.5 });
		const view = await render(<Mixer />);
		await heard(state);
		expect(status(view.container)).toBe(text);
	});

	it("names the volume, or every sound, at 0, and a piano without pieces", async () => {
		row.settings.ambienceMix = '{"master":0,"layers":{"rain":0.5}}';
		const view = await render(<Mixer />);
		await heard(playing);
		expect(status(view.container)).toBe("Silent: the volume is at 0");
		await act(async () => {
			row.settings = { ...row.settings, ambienceMix: '{"master":0.5,"layers":{"rain":0}}' };
			emit();
		});
		expect(status(view.container)).toBe("Silent: every sound is at 0");
		await act(async () => {
			row.settings = { ...row.settings, ambienceMix: '{"master":0.5,"layers":{"piano":0.5}}' };
			emit();
		});
		await heard({ isStarted: true, statuses: { piano: "not-downloaded" } });
		expect(status(view.container)).toBe("Silent: piano isn't available here");
	});

	it("says nothing is wrong while one of two sounds is heard, and offers a retry when none is", async () => {
		store({ rain: 0.5, wind: 0.5 });
		const view = await render(<Mixer />);
		await heard({ isStarted: true, statuses: { rain: "failed", wind: "playing" } });
		expect(status(view.container)).toBe("Playing");
		expect(view.queryButton("Try again")).toBeNull();
		await heard({ isStarted: true, statuses: { rain: "failed", wind: "needs-connection" } });
		row.retries = 0;
		await click(view.getButton("Try again"));
		expect(row.retries).toBe(1);
	});

	it("on the settings page a mix left on waits for a tap, and says that the next book plays it too", async () => {
		store({ rain: 0.5 });
		row.audio = { ...SILENT, isPreview: true };
		const view = await render(<Mixer />);
		await click(view.getButton("Start ambient sound"));
		await heard({ ...row.audio, statuses: { rain: "playing" } });
		expect(status(view.container)).toBe("Playing here, then with your next book");
		await click(view.getButton("Stop ambient sound"));
		expect(status(view.container)).toBe("Stopped");
	});

	it("with the start switch off the settings page promises no book the sound", async () => {
		store({ rain: 0.5 });
		row.settings.ambienceAutoStart = false;
		row.audio = { ...SILENT, isPreview: true };
		const view = await render(<Mixer />);
		expect(status(view.container)).toBe("Stopped");
		await click(view.getButton("Start ambient sound"));
		await heard({ ...row.audio, statuses: { rain: "playing" } });
		expect(status(view.container)).toBe("Playing until you leave this page");
	});
});

describe("what a mix's tap and update do", () => {
	const undo = () =>
		act(async () => {
			toast.mock.lastCall?.[1]?.action?.onClick();
		});

	it("Undo brings an unsaved mix back exactly, still playing or still stopped", async () => {
		const before = '{"master":0.35,"layers":{"rain":0.15,"whales":0.2}}';
		for (const ambienceOn of [true, false]) {
			toast.mockClear();
			row.settings = { ...row.settings, ambienceMix: before, ambienceOn };
			row.audio = SILENT;
			const view = await render(<Mixer />);
			await click(view.getButton("Rainy café"));
			expect(toast.mock.lastCall?.[0]).toBe("Your unsaved mix was replaced");
			await undo();
			expect(stored()).toEqual(parseAmbienceMix(before));
			expect(row.settings.ambienceOn).toBe(ambienceOn);
			expect(view.queryButton("Stop ambient sound") !== null).toBe(ambienceOn);
			view.unmount();
		}
	});

	it("Undo leaves the mix stopped when it was stopped since", async () => {
		store({ rain: 0.8, wind: 0.2 });
		const view = await render(<Mixer />);
		await heard({ isStarted: true });
		await click(view.getButton("Campfire"));
		await click(view.getButton("Stop ambient sound"));
		const undo = toast.mock.lastCall?.[1]?.action;
		await act(async () => undo?.onClick());
		expect(stored().layers).toEqual({ rain: 0.8, wind: 0.2 });
		expect(row.settings.ambienceOn).toBe(false);
		view.getButton("Start ambient sound");
	});

	it("an edit while another device's mix waits is made to the mix that is heard", async () => {
		const incoming = JSON.stringify({ master: 0.5, layers: { fire: 0.5 } });
		row.settings = { ambienceMix: incoming, ambienceOn: true, ambienceAutoStart: true };
		const mix = { master: 0.5, layers: { rain: 0.8 } };
		row.audio = { ...SILENT, isStarted: true, kept: { mix, incoming } };
		const view = await render(<Mixer />);
		await click(view.getButton("Wind"));
		expect(stored().layers).toEqual({ rain: 0.8, wind: 0.5 });
	});

	it("the last sound turned off ends the mix, also while an emptied one from another device waits", async () => {
		const incoming = JSON.stringify({ master: 0.5, layers: {} });
		row.settings = { ambienceMix: incoming, ambienceOn: false, ambienceAutoStart: true };
		const mix = { master: 0.5, layers: { rain: 0.8 } };
		row.audio = { ...SILENT, isStarted: true, kept: { mix, incoming } };
		const view = await render(<Mixer />);
		view.getButton("Stop ambient sound");
		await click(view.getButton("Turn off Rain"));
		expect(row.audio.kept).toBeNull();
		view.getButton("Start ambient sound");
	});

	it("piano added by its download leaves a stopped mix with sounds stopped", async () => {
		store({ rain: 0.8 });
		row.settings = { ...row.settings, ambienceOn: false };
		let mixer = {} as ReturnType<typeof useAmbienceMix>;
		const Probe = () => {
			mixer = useAmbienceMix();
			return null;
		};
		await render(<Probe />);
		await pianoArrives();
		expect(stored().layers).toEqual({ rain: 0.8, piano: 0.5 });
		expect(row.settings.ambienceOn).toBe(false);
		expect(mixer.isRunning).toBe(false);
	});

	it("piano added by its download starts an empty mix", async () => {
		row.settings = { ...row.settings, ambienceOn: false };
		const view = await render(<Mixer />);
		await pianoArrives();
		expect(stored().layers).toEqual({ piano: 0.5 });
		expect(row.isPianoAwaited).toBe(false);
		view.getButton("Stop ambient sound");
	});

	it("piano asked for on a page left since joins without starting any sound", async () => {
		row.settings = { ...row.settings, ambienceOn: false };
		const asked = await render(<Mixer />);
		await askForPiano();
		await asked.unmount();
		await render(<Mixer />);
		await pieceStored();
		expect(stored().layers).toEqual({ piano: 0.5 });
		expect(row.settings.ambienceOn).toBe(false);
		expect(row.audio.isStarted).toBe(false);
	});

	it("a piece that arrived with no page open starts no sound on the next one", async () => {
		row.settings = { ...row.settings, ambienceOn: false };
		row.isPianoAwaited = true;
		row.hasPieces = true;
		await render(<Mixer />);
		expect(stored().layers).toEqual({ piano: 0.5 });
		expect(row.settings.ambienceOn).toBe(false);
		expect(row.audio.isStarted).toBe(false);
	});

	it("piano turned off while its first piece loads stays off", async () => {
		store({ rain: 0.8, piano: 0.5 });
		const view = await render(<Mixer />);
		await askForPiano();
		await click(view.getButton("Turn off Piano"));
		await pieceStored();
		expect(stored().layers).toEqual({ rain: 0.8 });
	});

	it("a saved mix picked while the first piece loads stays exact, a starter takes the piano", async () => {
		row.saved = [saved("Night train")];
		const view = await render(<Mixer />);
		await askForPiano();
		await click(view.getButton("Night train"));
		await pieceStored();
		expect(stored().layers.piano).toBeUndefined();

		row.hasPieces = false;
		await askForPiano();
		await click(view.getButton("Rainy café"));
		await pieceStored();
		expect(stored().layers.piano).toBe(0.5);
	});

	it("piano added by its download waits for the settings, whose mix it must not replace", async () => {
		store({ rain: 0.8 });
		row.areSettingsPending = true;
		await render(<Mixer />);
		await pianoArrives();
		expect(row.writes).toEqual([]);
		await act(async () => {
			row.areSettingsPending = false;
			emit();
		});
		expect(stored().layers).toEqual({ rain: 0.8, piano: 0.5 });
	});

	it("replacing a saved mix, a starter or an empty mix offers no Undo", async () => {
		row.saved = [saved("Night train")];
		const view = await render(<Mixer />);
		await click(view.getButton("Night train"));
		await click(view.getButton("Rainy café"));
		await click(view.getButton("Night train"));
		expect(toast).not.toHaveBeenCalled();
	});

	it("a starter with piano on top is no tuned mix, until a saved mix takes the piano", async () => {
		row.saved = [saved("Night train")];
		store({ rain: 0.55, cafe: 0.35, piano: 0.5 });
		const view = await render(<Mixer />);
		await click(view.getButton("Campfire"));
		expect(stored().layers.piano).toBe(0.5);
		expect(toast).not.toHaveBeenCalled();
		await click(view.getButton("Night train"));
		expect(toast.mock.lastCall?.[0]).toBe("Your unsaved mix was replaced");
	});

	it("Update takes the current sounds under the same name and place, and can be undone", async () => {
		row.saved = [saved("First"), saved("Night train")];
		row.settings.ambienceMix = '{"master":0.8,"layers":{"rain":0.3}}';
		const view = await render(<Mixer />);
		await click(view.getButton("More for Night train"));
		await press("Update with current sounds");
		expect(row.saved).toEqual([
			saved("First"),
			saved("Night train", { mix: { master: 0.8, layers: { rain: 0.3 } } }),
		]);
		expect(pressed(view.getButton("Night train"))).toBe("true");
		expect(toast.mock.lastCall?.[0]).toBe('Updated "Night train"');
		await undo();
		expect(row.saved).toEqual([saved("First"), saved("Night train")]);
	});

	it("Update is not offered for the mix that already is the current one", async () => {
		row.saved = [saved("Night train")];
		const view = await render(<Mixer />);
		await click(view.getButton("Night train"));
		await click(view.getButton("More for Night train"));
		expect(document.body.textContent).toContain("Rename");
		expect(document.body.textContent).not.toContain("Update with current sounds");
	});
});
