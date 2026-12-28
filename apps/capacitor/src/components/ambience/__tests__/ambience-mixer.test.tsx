import { parseAmbienceMix } from "@lesefluss/core";
import { act, useSyncExternalStore } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AmbienceState } from "@/services/ambience/controller";
import { click, render } from "@/test/render";

const row = vi.hoisted(() => ({
	listeners: new Set<() => void>(),
	settings: { ambienceMix: null as string | null, ambienceOn: true },
	audio: { statuses: {}, isVoiceOn: false } as unknown,
	writes: [] as [string, unknown][],
	previews: [] as unknown[],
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
