import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReaderApi } from "@/pages/reader/reader-api/types";
import { type Rendered, render } from "@/test/render";
import type { PositionController } from "../../position/controller";
import { PlaybackControls } from "../playback-controls";
import type { Voice } from "../use-voice";

const settings = vi.hoisted(() => ({ update: vi.fn(), ttsFollow: true }));
const sheets = vi.hoisted(() => ({
	timer: null as null | { open: boolean; items: { label: string; onSelect(): void }[] },
	voice: null as null | {
		open: boolean;
		language: string | null;
		onSelect(v: string | null): void;
		onOpenSettings(): void;
	},
}));

const navigate = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-router", () => ({ useRouter: () => ({ navigate }) }));
vi.mock("@/hooks/use-auto-save-settings", () => ({
	useAutoSaveSettings: () => ({
		settings: { ttsFollow: settings.ttsFollow },
		updateSetting: settings.update,
	}),
}));
vi.mock("@/services/db/hooks", () => ({
	queryHooks: { useSettings: () => ({ data: { ttsVoices: "{}" } }) },
}));
vi.mock("@/contexts/theme-context", () => ({ useTheme: () => ({ theme: "dark" }) }));
vi.mock("@/components/action-sheet", () => ({
	ActionSheet(props: NonNullable<typeof sheets.timer>) {
		sheets.timer = props;
		return null;
	},
}));
vi.mock("@/components/read-aloud/voice-sheet", () => ({
	VoiceSheet(props: NonNullable<typeof sheets.voice>) {
		sheets.voice = props;
		return null;
	},
}));

const voice = (over: Partial<Voice> = {}): Voice => ({
	status: "playing",
	toggle: vi.fn(),
	pause: vi.fn(),
	stop: vi.fn(),
	skip: vi.fn(),
	isOn: () => true,
	speech: { wpm: 180, voice: null } as Voice["speech"],
	measuredWpm: null,
	sleepTimer: { endsAt: null, isAtChapterEnd: false },
	setSleepTimer: vi.fn(),
	...over,
});

let view: Rendered | null = null;
afterEach(() => {
	view?.unmount();
	view = null;
	settings.update.mockReset();
	settings.ttsFollow = true;
});

const click = (button: HTMLButtonElement) => act(() => button.click());

const mount = (
	v: Voice,
	{ browsing = false, hasChapters = true, voiceWord = 500, visible = { first: 0, last: 100 } } = {},
) => {
	const controller = {
		back: vi.fn(),
		readFromHere: vi.fn(),
		browseAnchor: () => ({ word: voiceWord }),
	};
	const api = { visibleWords: () => visible } as unknown as ReaderApi;
	return render(
		<PlaybackControls
			voice={v}
			language="de"
			hasChapters={hasChapters}
			controller={controller as unknown as PositionController}
			browsing={browsing}
			api={api}
		/>,
	).then((r) => ({ r, controller }));
};

describe("the reader's listen controls (LESE-253)", () => {
	it("send sentence skips and pause to the voice", async () => {
		const v = voice();
		({ r: view } = await mount(v));
		await click(view.getButton("Previous sentence"));
		await click(view.getButton("Next sentence"));
		expect(v.skip).toHaveBeenNthCalledWith(1, -1);
		expect(v.skip).toHaveBeenNthCalledWith(2, 1);
		await click(view.getButton("Pause listening"));
		expect(v.toggle).toHaveBeenCalledOnce();
		expect(
			view.container.querySelector(".read-aloud-controls")?.hasAttribute("data-toast-clear"),
		).toBe(true);
	});

	it.each([
		"playing",
		"paused",
	] as const)("stop the voice while it is %s (LESE-440.2)", async (status) => {
		const v = voice({ status });
		({ r: view } = await mount(v));
		await click(view.getButton("Stop listening"));
		expect(v.stop).toHaveBeenCalledOnce();
	});

	it("link the voice picker to the Listen settings, closing it (LESE-440.2)", async () => {
		({ r: view } = await mount(voice()));
		await click(view.getButton("Voice"));
		act(() => sheets.voice?.onOpenSettings());
		expect(sheets.voice?.open).toBe(false);
		expect(navigate).toHaveBeenCalledWith({ href: "/tabs/settings/read-aloud" });
	});

	it("step the voice speed and save it as the voice's wpm", async () => {
		({ r: view } = await mount(voice()));
		await click(view.getButton("Increase voice speed"));
		expect(settings.update).toHaveBeenCalledWith("ttsWpm", expect.any(Number));
		expect(settings.update.mock.calls[0][1]).toBeGreaterThan(180);
	});

	it("open the sleep timer with its fixed choices, end of chapter only in a book with chapters", async () => {
		const v = voice();
		({ r: view } = await mount(v));
		await click(view.getButton("Sleep timer"));
		expect(sheets.timer?.open).toBe(true);
		expect(sheets.timer?.items.map((i) => i.label)).toEqual([
			"Off",
			"15 minutes",
			"30 minutes",
			"45 minutes",
			"60 minutes",
			"End of chapter",
		]);
		act(() => sheets.timer?.items[1].onSelect());
		expect(v.setSleepTimer).toHaveBeenCalledWith({ minutes: 15 });
		view.unmount();
		({ r: view } = await mount(v, { hasChapters: false }));
		expect(sheets.timer?.items.map((i) => i.label)).not.toContain("End of chapter");
	});

	it("open the voice picker for the book's language and save the choice under it", async () => {
		({ r: view } = await mount(voice()));
		await click(view.getButton("Voice"));
		expect(sheets.voice?.open).toBe(true);
		expect(sheets.voice?.language).toBe("de");
		act(() => sheets.voice?.onSelect("Anna"));
		expect(settings.update).toHaveBeenCalledWith("ttsVoices", JSON.stringify({ de: "Anna" }));
		expect(sheets.voice?.open).toBe(false);
	});

	it("while browsing carry the browse bar's Back to voice and Listen from here", async () => {
		const { r, controller } = await mount(voice(), { browsing: true });
		view = r;
		await click(view.getButton("Back to voice"));
		expect(controller.back).toHaveBeenCalledOnce();
		await click(view.getButton("Listen from here"));
		expect(controller.readFromHere).toHaveBeenCalledOnce();
	});

	it("with Follow off show and hide Back to voice as the voice leaves and comes back on screen while it reads (LESE-310)", async () => {
		vi.useFakeTimers();
		try {
			settings.ttsFollow = false;
			const at = { word: 50 };
			let controller: { browseAnchor: () => { word: number } };
			({ r: view, controller } = await mount(voice(), { browsing: true }));
			controller.browseAnchor = () => ({ word: at.word });
			await act(async () => vi.advanceTimersByTime(300));
			expect(view.queryButton("Back to voice")).toBeNull();
			at.word = 150;
			await act(async () => vi.advanceTimersByTime(300));
			expect(view.queryButton("Back to voice")).not.toBeNull();
			at.word = 90;
			await act(async () => vi.advanceTimersByTime(300));
			expect(view.queryButton("Back to voice")).toBeNull();
		} finally {
			vi.useRealTimers();
		}
	});

	it("with Follow off hide Back to voice while the spoken word is on screen, and show it once the view left it (LESE-310)", async () => {
		settings.ttsFollow = false;
		({ r: view } = await mount(voice(), { browsing: true, voiceWord: 50 }));
		expect(view.queryButton("Back to voice")).toBeNull();
		view.unmount();
		({ r: view } = await mount(voice(), { browsing: true, voiceWord: 500 }));
		expect(view.queryButton("Back to voice")).not.toBeNull();
		view.unmount();
		settings.ttsFollow = true;
		({ r: view } = await mount(voice(), { browsing: true, voiceWord: 50 }));
		expect(
			view.queryButton("Back to voice"),
			"Follow on: back re-attaches the view",
		).not.toBeNull();
	});

	it("LESE-261: Listen from here while paused reads on from the browsed spot", async () => {
		const v = voice({ status: "paused" });
		const { r, controller } = await mount(v, { browsing: true });
		view = r;
		await click(view.getButton("Listen from here"));
		expect(controller.readFromHere).toHaveBeenCalledOnce();
		expect(v.toggle).toHaveBeenCalledOnce();
	});

	it("show nothing while the voice is off", async () => {
		({ r: view } = await mount(voice({ status: "off" })));
		expect(view.container.querySelector(".read-aloud-controls")).toBeNull();
	});
});
