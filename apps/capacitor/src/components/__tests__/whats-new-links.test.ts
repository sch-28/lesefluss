import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { changelog } from "@lesefluss/core";
import { describe, expect, it } from "vitest";

const ROUTE_TREE = readFileSync(resolve(__dirname, "../../routeTree.gen.ts"), "utf8");
const FULL_PATHS = ROUTE_TREE.slice(
	ROUTE_TREE.indexOf("export interface FileRoutesByFullPath"),
	ROUTE_TREE.indexOf("export interface FileRoutesByTo"),
);

const isRoute = (path: string) =>
	FULL_PATHS.includes(`'${path}':`) || FULL_PATHS.includes(`'${path}/':`);

describe("changelog Show me links", () => {
	it("every link is a route of the app", () => {
		const links = changelog.flatMap((e) => (e.link && e.link !== "rsvp" ? [e.link] : []));
		expect(links.length).toBeGreaterThan(0);
		for (const link of links) {
			expect(isRoute(link.split("?")[0] ?? link), link).toBe(true);
		}
	});
});
