import { act, type ComponentProps, type ReactNode, useContext, useSyncExternalStore } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { paletteGroups } from "@/commands/palette-results";
import { activeCommands } from "@/commands/registry";
import { PIANO_PIECES } from "@/services/ambience/pieces";
import { click, render } from "@/test/render";
import type { PageDrawing } from "../../pages/marks/page-drawing";
import type { ReaderAction } from "../action-list";

const row = vi.hoisted(() => ({
	listeners: new Set<() => void>(),
	settings: { ambienceMix: null as string | null, ambienceOn: false },
	audio: { statuses: {}, isVoiceOn: false } as {
		statuses: object;
		isVoiceOn: boolean;
		isWaitingForTap?: boolean;
		isSessionPaused?: boolean;
	},
	headerPx: 600,
}));
const noisy = vi.hoisted(() => ({ unplug: () => {} }));
vi.mock("@/services/noisy-audio", () => ({
	subscribeNoisyAudio: (handler: () => void) => {
		noisy.unplug = handler;
		return () => {};
	},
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
		useSavedMixes: () => ({ data: [], isSuccess: true }),
		useSavedMixMutations: () => ({ add: {}, rename: {}, setDeleted: {} }),
	},
}));
vi.mock("@/hooks/use-auto-save-settings", () => ({
	useAutoSaveSettings: () => ({
		updateSetting: (key: string, value: unknown) => {
			row.settings = { ...row.settings, [key]: value };
			for (const listener of row.listeners) listener();
		},
		replaceAll: async () => {},
	}),
}));
vi.mock("@/services/ambience/ambience", () => {
	return {
		ambience: {
			subscribe: () => () => {},
			state: () => row.audio,
			preview: () => {},
			start: () => {},
			stop: () => {},
		},
	};
});

vi.mock("@/hooks/use-element-width", () => ({ useElementWidth: () => row.headerPx }));
vi.mock("@/components/app-shell/page-header", () => ({
	PageHeader: ({ right }: { right: ReactNode }) => <header>{right}</header>,
}));
vi.mock("../reader-menu", () => ({ ReaderMenu: () => null }));
vi.mock("../draw-header-actions", () => ({ DrawHeaderActions: () => null }));
vi.mock("../reader-header-actions", async () => {
	const { ActionButton } = await import("../action-button");
	return {
		ReaderHeaderActions: ({ actions }: { actions: ReaderAction[] }) =>
			actions.map((action) => <ActionButton key={action.id} action={action} />),
	};
});

const { ReaderAmbience } = await import("../reader-ambience");
const { AmbienceContext } = await import("../ambience-context");
const { AmbienceCue } = await import("../ambience-cue");
const { ChromeFrame } = await import("../chrome-frame");
const { ReaderHeader } = await import("../reader-header");

const CUE = /^Ambient sound is on\. Open mixer/;
const Header = ({ isDrawing = false }: { isDrawing?: boolean }) => (
	<ReaderHeader
		{...({ book: { title: "Comic" } } as Omit<ComponentProps<typeof ReaderHeader>, "drawing">)}
		columnPx={600}
		drawing={isDrawing ? ({ isOn: true } as PageDrawing) : null}
	/>
);
const command = (id = "reader.ambience") => {
	const found = activeCommands().find((c) => c.id === id);
	if (!found) throw new Error("not registered");
	return found;
};
const stopButton = () =>
	document.querySelector<HTMLElement>('button[aria-label="Stop ambient sound"]');
const play = (layers: Record<string, number>, master = 0.5) => {
	row.settings = { ambienceMix: JSON.stringify({ master, layers }), ambienceOn: true };
	const statuses = Object.fromEntries(Object.keys(layers).map((id) => [id, "playing"]));
	row.audio = { statuses, isVoiceOn: false };
};

beforeEach(() => {
	row.settings = { ambienceMix: null, ambienceOn: false };
	row.audio = { statuses: {}, isVoiceOn: false };
	row.headerPx = 600;
});

describe("ambient sound in the reader", () => {
	it("the cue names the mix and leads to Stop, so silence is two taps", async () => {
		play({ rain: 0.5, cafe: 0.3 });
		const view = await render(
			<ReaderAmbience>
				<AmbienceCue isHeaderHidden />
			</ReaderAmbience>,
		);
		const cue = view.getButton(CUE);
		expect(cue.textContent).toContain("Rain · Café");
		await click(cue);
		const stop = stopButton();
		if (!stop) throw new Error("no Stop");
		await click(stop);
		expect(row.settings.ambienceOn).toBe(false);
		expect(view.queryButton(CUE)).toBeNull();
	});

	it("unplugged headphones stop the mix (LESE-438.4 ac-1)", async () => {
		play({ rain: 0.5 });
		await render(<ReaderAmbience>{null}</ReaderAmbience>);
		expect(command().title).toBe("Stop ambient sound");
		await act(async () => noisy.unplug());
		expect(row.settings.ambienceOn).toBe(false);
		expect(command().title).toBe("Start ambient sound");
	});

	it("asks for a sound again only on the next Start, not on reopening the mixer", async () => {
		await render(<ReaderAmbience>{null}</ReaderAmbience>);
		const start = () =>
			document.querySelector<HTMLElement>('button[aria-label="Start ambient sound"]');
		const open = () => act(async () => command("reader.ambience-mixer").run());
		await open();
		await click(start() as HTMLElement);
		expect(document.body.textContent).toContain("Pick a mix or a sound to start.");
		await act(async () => {
			document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
		});
		await vi.waitFor(() => expect(start()).toBeNull());
		await open();
		expect(start()).not.toBeNull();
		expect(document.body.textContent).not.toContain("Pick a mix or a sound to start.");
	});

	it("has a room of its own in the frame, under the bars, and keeps it while a voice reads", async () => {
		play({ rain: 0.5 });
		const ui = () => (
			<ReaderAmbience>
				<ChromeFrame
					fullscreen={{ hidesHeader: true } as ComponentProps<typeof ChromeFrame>["fullscreen"]}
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

	it("no cue while off, with an empty mix, or beside the header", async () => {
		const ui = (
			<ReaderAmbience>
				<AmbienceCue isHeaderHidden />
			</ReaderAmbience>
		);
		const view = await render(ui);
		expect(view.queryButton(CUE)).toBeNull();
		play({});
		await view.rerender(
			<ReaderAmbience>
				<AmbienceCue isHeaderHidden />
			</ReaderAmbience>,
		);
		expect(view.queryButton(CUE)).toBeNull();
		play({ rain: 0.5 });
		await view.rerender(
			<ReaderAmbience>
				<Header />
				<AmbienceCue isHeaderHidden={false} />
			</ReaderAmbience>,
		);
		expect(view.queryButton(CUE)).toBeNull();
		expect(view.getButton("Ambient sound, on: Rain").className).toContain("text-primary");
	});

	it("the frame itself brings the cue when fullscreen hides the header", async () => {
		play({ rain: 0.5 });
		const ui = (hidesHeader: boolean) => (
			<ReaderAmbience>
				<ChromeFrame
					fullscreen={{ hidesHeader } as ComponentProps<typeof ChromeFrame>["fullscreen"]}
					header={<Header />}
					canRest
					columnPx={600}
					bars={null}
					strip={null}
				>
					<p>text</p>
				</ChromeFrame>
			</ReaderAmbience>
		);
		const view = await render(ui(false));
		expect(view.queryButton(CUE)).toBeNull();
		await view.rerender(ui(true));
		expect(view.queryButton(CUE)).not.toBeNull();
	});

	it("is not shown as on while the browser waits for a tap", async () => {
		play({ rain: 0.5 });
		row.audio = { statuses: { rain: "playing" }, isVoiceOn: false, isWaitingForTap: true };
		const view = await render(
			<ReaderAmbience>
				<Header />
				<AmbienceCue isHeaderHidden />
			</ReaderAmbience>,
		);
		expect(view.queryButton(CUE)).toBeNull();
		expect(view.queryButton(/^Ambient sound, on/)).toBeNull();
	});

	it.each([
		[{ isSessionPaused: true }, "Silent while reading is paused"],
		[{ isVoiceOn: true }, "Silent until you close Listen"],
		[{ isWaitingForTap: true }, "Silent until you tap anywhere"],
		[{ statuses: { rain: "needs-connection" } }, "Silent: needs a connection"],
		[{ master: 0 }, "Silent: the volume is at 0"],
		[{ statuses: { rain: "loading" } }, "Loading"],
	])("the button says why a started mix is silent (LESE-438 ac-2): %o", async (given, reason) => {
		const { master, ...state } = { master: 0.5, ...given };
		play({ rain: 0.5 }, master);
		row.audio = { statuses: {}, isVoiceOn: false, ...state };
		const view = await render(
			<ReaderAmbience>
				<Header />
			</ReaderAmbience>,
		);
		const name = `Ambient sound: Rain. ${reason}`;
		expect(view.getButton(name).title).toBe(name);
	});

	it("beside the header the text keeps its room at any width, drawing or not (LESE-440.4 ac-3)", async () => {
		const ui = (isDrawing: boolean) => (
			<ReaderAmbience>
				<Header isDrawing={isDrawing} />
				<AmbienceCue isHeaderHidden={false} />
			</ReaderAmbience>
		);
		play({ rain: 0.5 });
		for (const px of [320, 390, 600]) {
			row.headerPx = px;
			const view = await render(ui(false));
			const room = () => view.container.querySelector(".reader-ambience-room");
			expect(room()).toBeNull();
			expect(view.queryButton("Ambient sound, on: Rain")).not.toBeNull();
			await view.rerender(ui(true));
			expect(room()).toBeNull();
			expect(view.queryButton(/^Ambient sound/)).toBeNull();
			view.unmount();
		}
	});

	it("the button says on only while something is heard, the cue only what is", async () => {
		const ui = () => (
			<ReaderAmbience>
				<Header />
			</ReaderAmbience>
		);
		play({ rain: 0.5, cafe: 0.3 });
		const view = await render(ui());
		const isMarked = () => view.queryButton("Ambient sound, on: Rain · Café") !== null;
		expect(isMarked()).toBe(true);
		row.audio = { statuses: {}, isVoiceOn: true };
		await view.rerender(ui());
		expect(isMarked()).toBe(false);
		expect(view.getButton(/^Ambient sound: Rain · Café\. Silent/).className).not.toContain(
			"text-primary",
		);
		row.audio = { statuses: { rain: "failed", cafe: "needs-connection" }, isVoiceOn: false };
		await view.rerender(ui());
		expect(isMarked()).toBe(false);
		play({});
		row.audio = { statuses: {}, isVoiceOn: false };
		await view.rerender(ui());
		expect(isMarked()).toBe(false);

		row.headerPx = 390;
		play({ rain: 0.5, cafe: 0.3 });
		row.audio = { statuses: { rain: "failed", cafe: "playing" }, isVoiceOn: false };
		const narrow = await render(
			<ReaderAmbience>
				<AmbienceCue isHeaderHidden />
			</ReaderAmbience>,
		);
		expect(narrow.getButton(CUE).textContent).toMatch(/: Café$/);
		play({ rain: 0.2, wind: 0, cafe: 0.9 });
		row.audio = { statuses: { rain: "playing", cafe: "playing" }, isVoiceOn: false };
		const quiet = await render(
			<ReaderAmbience>
				<AmbienceCue isHeaderHidden />
			</ReaderAmbience>,
		);
		expect(quiet.getButton(CUE).textContent).toMatch(/: Café · Rain$/);
	});

	it.skipIf(!PIANO_PIECES.length)("the palette finds both commands by piano", async () => {
		await render(<ReaderAmbience>{null}</ReaderAmbience>);
		const found = paletteGroups(activeCommands(), "piano").flatMap(({ commands }) =>
			commands.map(({ id }) => id),
		);
		expect(found).toEqual(expect.arrayContaining(["reader.ambience", "reader.ambience-mixer"]));
	});

	it("the palette opens the mixer, on or off", async () => {
		const Probe = () => <i>{String(useContext(AmbienceContext)?.isMixerOpen)}</i>;
		play({ rain: 0.5 });
		const view = await render(
			<ReaderAmbience>
				<Probe />
			</ReaderAmbience>,
		);
		await act(async () => command("reader.ambience-mixer").run());
		expect(view.text()).toContain("true");
		expect(row.settings.ambienceOn).toBe(true);
	});

	it("the palette starts and stops a mix, and opens the mixer when there is nothing to play", async () => {
		const Probe = () => <i>{String(useContext(AmbienceContext)?.isMixerOpen)}</i>;
		const view = await render(
			<ReaderAmbience>
				<Probe />
			</ReaderAmbience>,
		);
		await act(async () => command().run());
		expect(row.settings.ambienceOn).toBe(false);
		expect(view.text()).toContain("true");
		await act(async () => {
			play({ rain: 0.5 });
			for (const listener of row.listeners) listener();
		});
		expect(command().title).toBe("Stop ambient sound");
		await act(async () => command().run());
		expect(row.settings.ambienceOn).toBe(false);
		expect(command().title).toBe("Start ambient sound");
		await act(async () => command().run());
		expect(row.settings.ambienceOn).toBe(true);
	});
});
