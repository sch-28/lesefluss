import {
	createMemoryHistory,
	createRootRoute,
	createRoute,
	createRouter,
	Outlet,
	RouterProvider,
} from "@tanstack/react-router";
import { useEffect } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { flush, type Rendered, render } from "../../../test/render";
import { useIsFullScreen } from "../use-is-full-screen";

let rendered: Rendered | undefined;
afterEach(() => {
	rendered?.unmount();
	rendered = undefined;
});

function Root() {
	const isFullScreen = useIsFullScreen();
	return isFullScreen ? (
		<Outlet />
	) : (
		<div data-testid="shell">
			<Outlet />
		</div>
	);
}

function setup() {
	let mounts = 0;
	let releaseLoader = () => {};
	const loaderDone = new Promise<void>((resolve) => {
		releaseLoader = resolve;
	});
	function ReadingOrder() {
		useEffect(() => {
			mounts++;
		}, []);
		return <p>reading order</p>;
	}
	const root = createRootRoute({ component: Root });
	const router = createRouter({
		routeTree: root.addChildren([
			createRoute({
				getParentRoute: () => root,
				path: "/tabs/library/collections/$id",
				component: ReadingOrder,
			}),
			createRoute({
				getParentRoute: () => root,
				path: "/tabs/reader/$id",
				loader: () => loaderDone,
				component: () => <p>reader</p>,
			}),
		]),
		history: createMemoryHistory({ initialEntries: ["/tabs/library/collections/c1"] }),
	});
	return { router, releaseLoader, mounts: () => mounts };
}

describe("full-screen layout while the reader route loads (LESE-408)", () => {
	it("keeps the outgoing page in its shell, mounted once, until the reader is ready", async () => {
		const { router, releaseLoader, mounts } = setup();
		rendered = await render(<RouterProvider router={router} />);
		await flush();
		expect(mounts()).toBe(1);

		const navigation = router.navigate({ to: "/tabs/reader/$id", params: { id: "b1" } });
		await flush();
		expect(router.state.location.pathname).toBe("/tabs/reader/b1");
		expect(rendered.container.textContent).toContain("reading order");
		expect(rendered.container.querySelector("[data-testid=shell]")).not.toBeNull();
		expect(mounts()).toBe(1);

		releaseLoader();
		await navigation;
		await flush();
		expect(rendered.container.textContent).toContain("reader");
		expect(rendered.container.querySelector("[data-testid=shell]")).toBeNull();
		expect(mounts()).toBe(1);
	});
});
