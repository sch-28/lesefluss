import { expect, type Page, test } from "@playwright/test";
import { openBookFromLibrary, seedFixture } from "./helpers/seed";
import { reader } from "./page-objects/reader";

/** Who is in the scene, and names to add, on the Glossary tab (LESE-8). */

const TITLE = "Scene Book";
const filler = (n: number) =>
	Array.from(
		{ length: n },
		() => "<p>nothing much happened for quite a while on that long road.</p>",
	);
const about = (name: string) =>
	Array.from({ length: 4 }, () => `<p>then old ${name} walked by, and ${name} waved at them.</p>`);

async function open(page: Page) {
	await page.setViewportSize({ width: 1280, height: 700 });
	await seedFixture(
		page,
		{
			title: TITLE,
			chapters: [
				{
					id: "c1",
					href: "c1.htm",
					body: [
						...about("Darrow"),
						...about("Mustang"),
						...filler(160),
						...about("Sevro"),
						...filler(60),
					].join(""),
				},
			],
			navPoints: [{ label: "One", href: "c1.htm" }],
		},
		"scene.epub",
	);
	await openBookFromLibrary(page, TITLE);
	await reader.expectLoaded(page);
	await reader.waitOpenSettled(page);
	await reader.openContents(page);
	await page.getByRole("button", { name: "Keep open" }).click();
	await page.getByTestId("reader-pane").getByRole("radio", { name: "Glossary" }).click();
}

test("a suggested name is added with one tap, shows in the scene and follows the view", async ({
	page,
}) => {
	await open(page);
	const pane = page.getByTestId("reader-pane");
	const scene = pane.getByTestId("glossary-scene");
	await reader.wheel(page, 900);
	await expect(pane.getByRole("button", { name: "Add Darrow" })).toBeVisible();
	await expect(pane.getByText("Sevro"), "a name still ahead is no suggestion").toHaveCount(0);

	// Looking ahead is not reading: a name there is offered only once reading moves there.
	await pane.getByRole("radio", { name: "Contents" }).click();
	await pane.getByPlaceholder("0-100").fill("85");
	await pane.getByRole("button", { name: "Go", exact: true }).click();
	await expect(reader.browseBar(page)).toBeVisible();
	await pane.getByRole("radio", { name: "Glossary" }).click();
	await expect(pane.getByRole("button", { name: "Add Darrow" })).toBeVisible();
	await page.waitForTimeout(1500);
	await expect(pane.getByRole("button", { name: "Add Sevro" })).toHaveCount(0);
	await page.getByRole("button", { name: /Read here/ }).click();
	await expect(pane.getByRole("button", { name: "Add Sevro" })).toBeVisible();

	await reader.wheel(page, -40_000);
	await reader.waitPositionQuiet(page);
	await pane.getByRole("button", { name: "Add Darrow" }).click();
	await expect(pane.getByRole("button", { name: "Darrow added" })).toBeVisible();
	await page.mouse.move(300, 300);
	await expect(scene.getByRole("button", { name: /Darrow/ })).toBeVisible();
	await expect(pane.getByRole("button", { name: "Add Darrow" })).toHaveCount(0);

	await reader.wheel(page, 6000);
	await expect(scene).toContainText("No one from your glossary here.");
});

test("a dismissed name stays away after a reload, and Undo brings it back", async ({ page }) => {
	await open(page);
	const pane = page.getByTestId("reader-pane");
	await reader.wheel(page, 900);
	const add = pane.getByRole("button", { name: "Add Darrow" });
	await pane.getByRole("button", { name: "Dismiss Darrow" }).click();
	await expect(add).toHaveCount(0);
	await page.getByRole("button", { name: "Undo" }).click();
	await expect(add).toBeVisible();
	await pane.getByRole("button", { name: "Dismiss Darrow" }).click();
	await reader.waitPositionQuiet(page);
	await page.reload();
	await reader.expectLoaded(page);
	await expect(pane.getByText("No entries yet.")).toBeVisible();
	await expect(pane.getByRole("button", { name: "Add Mustang" })).toBeVisible();
	await expect(add).toHaveCount(0);
});
