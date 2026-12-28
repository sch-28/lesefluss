import { parseAmbienceMix, SAVED_MIX_LIMIT, SAVED_MIX_NAME_MAX } from "@lesefluss/core";
import { act, useSyncExternalStore } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AmbienceState } from "@/services/ambience/controller";
import type { SavedMix } from "@/services/db/queries/saved-mixes";
import { click, render } from "@/test/render";

const row = vi.hoisted(() => ({
	listeners: new Set<() => void>(),
	settings: { ambienceMix: null as string | null, ambienceOn: true },
	audio: { statuses: {}, isVoiceOn: false } as unknown,
	writes: [] as [string, unknown][],
	previews: [] as unknown[],
	saved: [] as SavedMix[],
	trash: [] as SavedMix[],
	isBroken: false,
	isPending: false,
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
				add: { mutateAsync: async (mix: SavedMix) => write([...row.saved, mix]) },
				rename: {
					mutateAsync: async ({ id, name }: { id: string; name: string }) =>
						write(row.saved.map((mix) => (mix.id === id ? { ...mix, name } : mix))),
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
		updateSetting: (key: string, value: unknown) => {
			row.writes.push([key, value]);
			row.settings = { ...row.settings, [key]: value };
			emit();
		},
	}),
}));
vi.mock("@/services/ambience/ambience", () => ({
	ambience: {
		subscribe,
		state: () => row.audio,
		preview: (mix: unknown) => row.previews.push(mix),
	},
}));

const toast = vi.hoisted(() => vi.fn<(text: string, options?: ToastOptions) => void>());
type ToastOptions = { action?: { label: string; onClick: () => void } };
vi.mock("../../toast", () => ({ toast: { success: toast, error: toast } }));

const { AmbienceMixer } = await import("../ambience-mixer");
const { useAmbienceMix } = await import("../use-ambience-mix");
const Mixer = () => <AmbienceMixer mixer={useAmbienceMix()} />;

const stored = () => parseAmbienceMix(row.settings.ambienceMix);
const store = (layers: Record<string, number>) => {
	row.settings.ambienceMix = JSON.stringify({ master: 0.5, layers });
};
const report = (statuses: AmbienceState["statuses"], isVoiceOn = false) =>
	act(async () => {
		row.audio = { statuses, isVoiceOn };
		emit();
	});
const sliderOf = (container: HTMLElement, name: string) => {
	const slider = container.querySelector<HTMLElement>(`[role=slider][aria-label="${name}"]`);
	if (!slider) throw new Error(`no slider ${name}`);
	return slider;
};
const note = (container: HTMLElement) => container.querySelector("[role=status]")?.textContent;

beforeEach(() => {
	row.settings = { ambienceMix: null, ambienceOn: true };
	row.audio = { statuses: {}, isVoiceOn: false };
	row.writes = [];
	row.previews = [];
	row.saved = [];
	row.isBroken = false;
	row.isPending = false;
	toast.mockClear();
});

describe("ambience mixer", () => {
	it("adds a sound at half volume and takes it out from its row", async () => {
		const view = await render(<Mixer />);
		expect(view.text()).toContain("Nothing playing.");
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
		expect(row.writes).toHaveLength(1);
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

	it("while off, says to turn it on rather than to pick a sound it would not take", async () => {
		row.settings.ambienceOn = false;
		const view = await render(<Mixer />);
		expect(view.text()).toContain("Turn on ambient sound to pick a mix or a sound.");
		expect(view.text()).not.toContain("Nothing playing.");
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

	it("says why it is silent under read-aloud, and takes no input while off", async () => {
		const view = await render(<Mixer />);
		await report({}, true);
		expect(note(view.container)).toBe("Silent while the book is read aloud.");
		row.settings = { ...row.settings, ambienceOn: false };
		await act(async () => emit());
		expect(view.queryButton("Rain")).toBeNull();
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
	it("saves the current mix under a name, after the starter mixes", async () => {
		row.settings.ambienceMix = '{"master":0.8,"layers":{"rain":0.3,"cafe":0.6,"whales":0.2}}';
		const view = await render(<Mixer />);
		await click(view.getButton("Save mix"));
		expect(field().value).toBe("Café · Rain");
		await typeName("Deep focus");
		await press("Save");
		expect(row.saved).toMatchObject([
			{
				name: "Deep focus (2)",
				mix: { master: 0.8, layers: { rain: 0.3, cafe: 0.6, whales: 0.2 } },
			},
		]);
		const chip = view.getButton("Deep focus (2)");
		expect(pressed(chip)).toBe("true");
		expect(view.getButton("Deep focus").compareDocumentPosition(chip)).toBe(4);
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
		await typeName("Sleeper");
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

	it("offers no saving while nothing plays", async () => {
		const view = await render(<Mixer />);
		expect(view.getButton("Save mix").disabled).toBe(true);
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

	it("while off, only the line about turning it on is not dimmed", async () => {
		row.settings.ambienceOn = false;
		const view = await render(<Mixer />);
		const line = [...view.container.querySelectorAll("p")].find((p) =>
			p.textContent?.startsWith("Turn on ambient sound"),
		);
		expect(line?.closest(".opacity-50, [inert]")).toBeNull();
		expect(view.container.querySelectorAll("[inert]")).toHaveLength(5);
	});
});
