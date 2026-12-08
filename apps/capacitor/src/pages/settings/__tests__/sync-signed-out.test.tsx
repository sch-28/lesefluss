import type React from "react";
import { act, Suspense } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "../../../test/render";

vi.mock("@tanstack/react-router", async (importOriginal) => ({
	...(await importOriginal<object>()),
	createFileRoute: () => (options: unknown) => ({ options }),
	useNavigate: () => vi.fn(),
}));
vi.mock("@/components/app-shell/page-header", () => ({
	PageHeader: ({ title }: { title: string }) => <h1>{title}</h1>,
}));
vi.mock("@/components/sync/cloud-storage", () => ({ CloudStorageSection: () => null }));
vi.mock("@/components/sync/danger-zone", () => ({
	DangerZone: (p: { isSynced: boolean; isInSection?: boolean }) => (
		<div
			data-testid="danger-zone"
			data-synced={String(p.isSynced)}
			data-in-section={String(!!p.isInSection)}
		/>
	),
}));
vi.mock("@/components/sync/delete-account", () => ({ DeleteAccountRow: () => null }));
vi.mock("@/components/sync/sign-in-panel", () => ({
	SignInPanel: () => <section data-testid="sign-in-panel" />,
}));
vi.mock("@/components/toast", () => ({ toast: { success: vi.fn() } }));
vi.mock("@/services/sync", () => ({ IS_WEB_BUILD: false }));
vi.mock("@/contexts/sync-context", () => ({
	useSyncContext: () => ({
		isLoggedIn: false,
		userEmail: null,
		isSyncing: false,
		lastSynced: null,
		syncError: null,
		logout: vi.fn(),
		syncNow: vi.fn(),
	}),
}));
vi.mock("@/services/db/hooks", () => ({
	queryHooks: {
		useSettings: () => ({ data: {} }),
		useSaveSettings: () => ({ mutate: vi.fn() }),
	},
}));

const { Route } = await import("../../../routes/tabs/settings/sync");

type Page = { options: { component: React.ComponentType & { preload?: () => Promise<void> } } };

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
});

describe("Cloud sync signed out (LESE-405)", () => {
	it("puts the local danger zone in its own On this device section after Sign in", async () => {
		const Component = (Route as unknown as Page).options.component;
		await act(async () => {
			await Component.preload?.();
		});
		view = await render(
			<Suspense fallback={null}>
				<Component />
			</Suspense>,
		);
		const section = [...view.container.querySelectorAll("h2")].find(
			(h) => h.textContent === "On this device",
		);
		const zone = view.container.querySelector<HTMLElement>("[data-testid=danger-zone]");
		expect(section).toBeDefined();
		expect(zone?.dataset).toMatchObject({ synced: "false", inSection: "true" });
		expect(section?.closest("section")?.contains(zone)).toBe(true);
		const panel = view.container.querySelector("[data-testid=sign-in-panel]");
		expect(panel && zone && panel.compareDocumentPosition(zone) & 4).toBeTruthy();
	});
});
