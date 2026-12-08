import type { OwnSocialProfile } from "@lesefluss/core";
import type React from "react";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "../../../test/render";

const state = vi.hoisted(() => ({
	calls: [] as string[],
	fail: null as null | string,
	availability: null as unknown,
	back: () => {},
	errors: [] as string[],
	blocker: { status: "idle" } as { status: string; proceed?: () => void; reset?: () => void },
	shouldBlock: (() => false) as () => boolean,
}));

vi.mock("@tanstack/react-router", () => ({
	Link: ({ children }: { children?: React.ReactNode }) => <a href="/">{children}</a>,
	useBlocker: (opts: { shouldBlockFn: () => boolean }) => {
		state.shouldBlock = opts.shouldBlockFn;
		return state.blocker;
	},
	useRouter: () => ({ history: { canGoBack: () => true, back: () => state.back() } }),
}));
vi.mock("@/components/app-shell/page-header", () => ({
	PageHeader: ({ right }: { right?: React.ReactNode }) => <header>{right}</header>,
}));
vi.mock("@/components/action-sheet", () => ({
	ActionSheet: ({
		open,
		items,
	}: {
		open: boolean;
		items: { label: string; onSelect: () => void }[];
	}) =>
		open ? (
			<div>
				{items.map((i) => (
					<button key={i.label} type="button" onClick={i.onSelect}>
						{i.label}
					</button>
				))}
			</div>
		) : null,
}));
vi.mock("@/components/confirm-dialog", () => ({
	ConfirmDialog: ({
		open,
		title,
		confirmLabel,
		onConfirm,
	}: {
		open: boolean;
		title: string;
		confirmLabel: string;
		onConfirm: () => void;
	}) =>
		open ? (
			<div>
				<p>{title}</p>
				<button type="button" onClick={onConfirm}>
					{confirmLabel}
				</button>
			</div>
		) : null,
}));
vi.mock("@/components/toast", () => ({
	toast: { error: (m: string) => state.errors.push(m), success: () => {} },
}));
vi.mock("@/services/social/cache", () => ({ useIsOnline: () => true }));
vi.mock("@/components/social/handle-claim-step", () => ({
	useHandleAvailability: () => state.availability,
}));
vi.mock("@/services/social/profile", () => {
	const step = (name: string) => () => ({
		mutateAsync: async (arg: unknown) => {
			state.calls.push(`${name}:${JSON.stringify(arg instanceof File ? arg.name : arg)}`);
			if (state.fail === name) throw new Error(name);
			return {};
		},
	});
	return {
		claimFailure: () => "taken",
		socialErrorBody: () => ({}),
		useClaimHandle: step("claim"),
		useUpdateSocialProfile: step("update"),
		useUploadAvatar: step("upload"),
		useSetAvatarSource: step("source"),
	};
});

const { SocialProfileEdit, avatarFileProblem, handleUnlocksAt } = await import(
	"../social-profile-edit"
);

const DAY = 86_400_000;
const profile = (overrides: Partial<OwnSocialProfile> = {}): OwnSocialProfile => ({
	userId: "me",
	handle: "ana",
	handleChangedAt: Date.now() - 60 * DAY,
	name: "Ana",
	bio: null,
	avatarUrl: null,
	hasAccountPicture: true,
	visibility: "friends",
	showCurrentlyReading: true,
	showFinished: true,
	showStats: true,
	showHighlights: true,
	showMilestones: true,
	feedEnabled: true,
	shareLiveReading: true,
	timeZone: null,
	...overrides,
});

let view: Rendered | undefined;
let backs = 0;
beforeEach(() => {
	state.calls = [];
	state.fail = null;
	state.availability = null;
	state.errors = [];
	state.blocker = { status: "idle" };
	backs = 0;
	state.back = () => backs++;
	URL.createObjectURL = () => "blob:preview";
	URL.revokeObjectURL = () => {};
});
afterEach(() => {
	view?.unmount();
	view = undefined;
});

function type(id: string, value: string) {
	const el = view?.container.querySelector<HTMLInputElement | HTMLTextAreaElement>(`#${id}`);
	if (!el) throw new Error(id);
	const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
	Object.getOwnPropertyDescriptor(proto.prototype, "value")?.set?.call(el, value);
	el.dispatchEvent(new Event("input", { bubbles: true }));
}

async function pickFile(file: File) {
	const input = view?.container.querySelector<HTMLInputElement>("[data-testid=avatar-file]");
	if (!input) throw new Error("no file input");
	Object.defineProperty(input, "files", { value: [file], configurable: true });
	await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
}

const click = (name: string | RegExp) => act(async () => view?.getButton(name).click());
const saveButton = () => view?.getButton("Save");

describe("SocialProfileEdit", () => {
	it("holds a picked picture until Save, then saves the fields before it", async () => {
		view = await render(<SocialProfileEdit profile={profile()} />);
		expect(saveButton()?.disabled).toBe(true);
		await pickFile(new File(["x"], "me.png", { type: "image/png" }));
		await act(async () => type("social-bio", "Reads at night"));
		expect(state.calls).toEqual([]);
		expect(view.text()).toContain("Unsaved");
		await click("Save");
		expect(state.calls).toEqual(['update:{"bio":"Reads at night"}', 'upload:"me.png"']);
		expect(backs).toBe(1);
	});

	it("refuses a file that is no picture before anything is sent", async () => {
		view = await render(<SocialProfileEdit profile={profile()} />);
		await pickFile(new File(["x"], "me.gif", { type: "image/gif" }));
		expect(state.errors).toEqual(["Use a JPEG, PNG or WebP image."]);
		expect(saveButton()?.disabled).toBe(true);
	});

	it("uses the account picture only once saved", async () => {
		view = await render(<SocialProfileEdit profile={profile()} />);
		await click(/Add a picture/);
		await click("Use my account picture");
		expect(state.calls).toEqual([]);
		await click("Save");
		expect(state.calls).toEqual(['source:{"source":"account"}']);
	});

	it("asks before a handle change and claims it with the name in one call", async () => {
		state.availability = { state: "available" };
		view = await render(<SocialProfileEdit profile={profile()} />);
		await act(async () => {
			type("social-handle", "ana_reads");
			type("social-display-name", "Ana R");
		});
		await click("Save");
		expect(state.calls).toEqual([]);
		expect(view.text()).toContain("Change your handle to @ana_reads?");
		await click("Change handle");
		expect(state.calls).toEqual(['claim:{"handle":"ana_reads","name":"Ana R"}']);
	});

	it("keeps Save off while a new handle is taken", async () => {
		state.availability = { state: "unavailable", reason: "taken" };
		view = await render(<SocialProfileEdit profile={profile()} />);
		await act(async () => type("social-handle", "bob"));
		expect(saveButton()?.disabled).toBe(true);
	});

	it("locks the handle within 30 days of the last change and says until when", async () => {
		view = await render(
			<SocialProfileEdit profile={profile({ handleChangedAt: Date.now() - 2 * DAY })} />,
		);
		const input = view.container.querySelector<HTMLInputElement>("#social-handle");
		expect(input?.disabled).toBe(true);
		expect(view.text()).toContain("You can change your handle again on");
	});

	it("stays with the edits and names the failure when the picture fails", async () => {
		state.fail = "upload";
		view = await render(<SocialProfileEdit profile={profile()} />);
		await pickFile(new File(["x"], "me.png", { type: "image/png" }));
		await click("Save");
		expect(backs).toBe(0);
		expect(state.errors).toEqual(["Couldn't update the avatar."]);
		expect(saveButton()?.disabled).toBe(false);
	});
});

describe("SocialProfileEdit saving and leaving", () => {
	it("saves handle, then name and bio, then the picture", async () => {
		state.availability = { state: "available" };
		view = await render(<SocialProfileEdit profile={profile()} />);
		await pickFile(new File(["x"], "me.png", { type: "image/png" }));
		await act(async () => {
			type("social-handle", "ana_reads");
			type("social-bio", "Hi");
		});
		await click("Save");
		await click("Change handle");
		expect(state.calls).toEqual([
			'claim:{"handle":"ana_reads","name":"Ana"}',
			'update:{"bio":"Hi"}',
			'upload:"me.png"',
		]);
	});

	it("stops at a refused handle: nothing else is sent and the form stays", async () => {
		state.availability = { state: "available" };
		state.fail = "claim";
		view = await render(<SocialProfileEdit profile={profile()} />);
		await pickFile(new File(["x"], "me.png", { type: "image/png" }));
		await act(async () => type("social-handle", "ana_reads"));
		await click("Save");
		await click("Change handle");
		expect(state.calls).toEqual(['claim:{"handle":"ana_reads","name":"Ana"}']);
		expect(backs).toBe(0);
		expect(state.errors).toHaveLength(1);
	});

	it("keeps what saved before a failed picture", async () => {
		state.fail = "upload";
		view = await render(<SocialProfileEdit profile={profile()} />);
		await act(async () => type("social-bio", "Hi"));
		await pickFile(new File(["x"], "me.png", { type: "image/png" }));
		await click("Save");
		expect(state.calls[0]).toBe('update:{"bio":"Hi"}');
		expect(backs).toBe(0);
	});

	it("blocks leaving only with unsaved edits, and not after a save", async () => {
		view = await render(<SocialProfileEdit profile={profile()} />);
		expect(state.shouldBlock()).toBe(false);
		await act(async () => type("social-bio", "Hi"));
		expect(state.shouldBlock()).toBe(true);
		await click("Save");
		expect(state.shouldBlock()).toBe(false);
	});

	it("asks before discarding and goes on only after Discard", async () => {
		const proceed = vi.fn();
		state.blocker = { status: "blocked", proceed, reset: vi.fn() };
		view = await render(<SocialProfileEdit profile={profile()} />);
		const dialog = document.body.textContent ?? "";
		expect(dialog).toContain("Discard changes?");
		const discard = [...document.body.querySelectorAll("button")].find(
			(b) => b.textContent === "Discard",
		);
		await act(async () => discard?.click());
		expect(proceed).toHaveBeenCalledOnce();
	});
});

describe("avatarFileProblem", () => {
	it("allows JPEG, PNG and WebP up to 5 MB", () => {
		expect(avatarFileProblem({ type: "image/webp", size: 5_000_000 })).toBeNull();
		expect(avatarFileProblem({ type: "image/jpeg", size: 5_000_001 })).toBe(
			"The image is larger than 5 MB.",
		);
		expect(avatarFileProblem({ type: "image/heic", size: 10 })).toBe(
			"Use a JPEG, PNG or WebP image.",
		);
	});
});

describe("handleUnlocksAt", () => {
	it("is 30 days after the last change, null once passed or before any", () => {
		const now = 100 * DAY;
		expect(handleUnlocksAt(profile({ handleChangedAt: now - DAY }), now)).toBe(now + 29 * DAY);
		expect(handleUnlocksAt(profile({ handleChangedAt: now - 30 * DAY }), now)).toBeNull();
		expect(handleUnlocksAt(profile({ handleChangedAt: null }), now)).toBeNull();
	});
});
