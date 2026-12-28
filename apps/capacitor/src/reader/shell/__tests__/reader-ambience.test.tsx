import { act, useContext, useSyncExternalStore } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { activeCommands } from "@/commands/registry";
import { click, render } from "@/test/render";

const row = vi.hoisted(() => ({
	listeners: new Set<() => void>(),
	settings: { ambienceMix: null as string | null, ambienceOn: false },
	audio: { statuses: {}, isVoiceOn: false },
}));
vi.mock("@/services/db/hooks", () => ({
	queryHooks: {
		useSettings: () => ({
			data: useSyncExternalStore(
				(listener) => {
					row.listeners.add(listener);
					return () => void row.listeners.delete(listener);
				},
				() => row.settings,
			),
		}),
	},
}));
vi.mock("@/hooks/use-auto-save-settings", () => ({
	useAutoSaveSettings: () => ({
		updateSetting: (key: string, value: unknown) => {
			row.settings = { ...row.settings, [key]: value };
			for (const listener of row.listeners) listener();
		},
	}),
}));
vi.mock("@/services/ambience/ambience", () => {
	return { ambience: { subscribe: () => () => {}, state: () => row.audio, preview: () => {} } };
});

const { ReaderAmbience } = await import("../reader-ambience");
const { AmbienceContext } = await import("../ambience-context");
const { AmbienceCue } = await import("../ambience-cue");
const { ChromeFrame } = await import("../chrome-frame");
const { AmbienceButton } = await import("../ambience-button");

const CUE = /^Ambient sound is on\. Open mixer/;
const command = () => {
	const found = activeCommands().find((c) => c.id === "reader.ambience");
	if (!found) throw new Error("not registered");
	return found;
};
const mixerSwitch = () => document.querySelector<HTMLElement>("[role=switch]");
const play = (layers: Record<string, number>) => {
	row.settings = { ambienceMix: JSON.stringify({ master: 0.5, layers }), ambienceOn: true };
};

beforeEach(() => {
	row.settings = { ambienceMix: null, ambienceOn: false };
	row.audio = { statuses: {}, isVoiceOn: false };
});

describe("ambient sound in the reader", () => {
	it("the cue names the mix and leads to the switch, so off is two taps", async () => {
		play({ rain: 0.5, cafe: 0.3 });
		const view = await render(
			<ReaderAmbience>
				<AmbienceCue />
			</ReaderAmbience>,
		);
		const cue = view.getButton(CUE);
		expect(cue.textContent).toContain("Rain · Café");
		await click(cue);
		const toggle = mixerSwitch();
		expect(toggle?.getAttribute("aria-checked")).toBe("true");
		if (toggle) await click(toggle);
		expect(row.settings.ambienceOn).toBe(false);
		expect(view.queryButton(CUE)).toBeNull();
	});

	it("has a room of its own in the frame, under the bars, and keeps it while a voice reads", async () => {
		play({ rain: 0.5 });
		const ui = () => (
			<ReaderAmbience>
				<ChromeFrame
					fullscreen={null}
					header={null}
					canRest
					columnPx={600}
					bars={<i data-testid="bars" />}
					strip={null}
				>
					<p>text</p>
				</ChromeFrame>
			</ReaderAmbience>
		);
		const view = await render(ui());
		const room = view.container.querySelector(".reader-nav-room > .reader-ambience-room");
		expect(room?.contains(view.getButton(CUE))).toBe(true);
		const bars = view.container.querySelector("[data-testid=bars]");
		expect(bars && room?.compareDocumentPosition(bars)).toBe(4);
		row.audio = { statuses: {}, isVoiceOn: true };
		await view.rerender(ui());
		expect(view.queryButton(CUE)).toBeNull();
		expect(view.container.querySelector(".reader-ambience-room")).toBe(room);
	});

	it("no cue while off, with an empty mix, or beside the header's button", async () => {
		const ui = (
			<ReaderAmbience>
				<AmbienceCue />
			</ReaderAmbience>
		);
		const view = await render(ui);
		expect(view.queryButton(CUE)).toBeNull();
		play({});
		await view.rerender(
			<ReaderAmbience>
				<AmbienceCue />
			</ReaderAmbience>,
		);
		expect(view.queryButton(CUE)).toBeNull();
		play({ rain: 0.5 });
		await view.rerender(
			<ReaderAmbience>
				<AmbienceButton />
				<AmbienceCue />
			</ReaderAmbience>,
		);
		expect(view.queryButton(CUE)).toBeNull();
		expect(view.getButton("Ambient sound, on").className).toContain("text-primary");
	});

	it("the palette turns it on, and opens the mixer when there is nothing to play", async () => {
		const Probe = () => <i>{String(useContext(AmbienceContext)?.isMixerOpen)}</i>;
		const view = await render(
			<ReaderAmbience>
				<Probe />
			</ReaderAmbience>,
		);
		await act(async () => command().run());
		expect(row.settings.ambienceOn).toBe(true);
		expect(view.text()).toContain("true");
		expect(command().title).toBe("Turn off ambient sound");
	});
});
