import { describe, expect, it } from "vitest";
import { sanitizeMarkup } from "../markup";
import { parseEntry } from "../stardict/entry";

const enc = new TextEncoder();
const bytes = (...parts: Array<string | number[]>) =>
	new Uint8Array(parts.flatMap((p) => (typeof p === "string" ? [...enc.encode(p)] : p)));

describe("parseEntry", () => {
	it("splits a sametypesequence entry, the last part running to the end", () => {
		expect(parseEntry(bytes("haʊs", [0], "<i>house</i>"), "th")).toEqual([
			{ kind: "text", text: "haʊs" },
			{ kind: "markup", format: "html", text: "<i>house</i>" },
		]);
	});

	it("reads each part's own type byte without sametypesequence, skipping binary parts", () => {
		const entry = bytes("m", "first", [0], "W", [0, 0, 0, 3], [1, 2, 3], "x", "<k>w</k>", [0]);
		expect(parseEntry(entry, null)).toEqual([
			{ kind: "text", text: "first" },
			{ kind: "markup", format: "xml", text: "<k>w</k>" },
		]);
	});

	it("cuts a binary part whose size runs past the end", () => {
		expect(parseEntry(bytes("m", "a", [0], "P", [0, 0, 0xff, 0xff], [1]), null)).toEqual([
			{ kind: "text", text: "a" },
		]);
	});
});

const clean = (markup: string, maxChars = 20_000) => sanitizeMarkup(markup, maxChars);

describe("sanitizeMarkup", () => {
	it("keeps bold, italic, lists and paragraphs, without their attributes", () => {
		expect(
			clean('<p class="x" style="color:red"><b>bold</b> <i>it</i></p><ul><li>one</li></ul>').nodes,
		).toEqual([
			{
				tag: "p",
				children: [{ tag: "b", children: ["bold"] }, " ", { tag: "i", children: ["it"] }],
			},
			{ tag: "ul", children: [{ tag: "li", children: ["one"] }] },
		]);
	});

	it("runs no script, loads no image or style and keeps no link", () => {
		const { nodes } = clean(
			'<script>alert(1)</script><style>p{}</style><img src="x" onerror="alert(1)">' +
				'<a href="javascript:alert(1)">tap</a><iframe>frame</iframe>' +
				'<span onclick="alert(1)">ok</span><svg><text>s</text></svg>',
		);
		expect(nodes).toEqual(["tap", { tag: "span", children: ["ok"] }]);
		expect(JSON.stringify(nodes)).not.toMatch(/alert|href|src|onerror|onclick|style/);
	});

	it("unwraps XDXF and Pango tags to their text", () => {
		expect(clean('<k>Haus</k> <c c="red">n</c> <span foreground="red">house</span>').nodes).toEqual(
			["Haus", " ", "n", " ", { tag: "span", children: ["house"] }],
		);
	});

	it("cuts the text at the limit and says so", () => {
		const { nodes, truncated } = clean(`<p>${"a".repeat(30)}</p><p>more</p>`, 10);
		expect(truncated).toBe(true);
		expect(nodes).toEqual([{ tag: "p", children: ["a".repeat(10)] }]);
		expect(clean("<p>short</p>", 10).truncated).toBe(false);
	});

	it("unwraps an element of more pieces than a call takes arguments", () => {
		const { nodes } = clean(`<k>${"a<wbr>".repeat(130_000)}</k>`, Number.POSITIVE_INFINITY);
		expect(nodes).toHaveLength(130_000);
	});

	it("flattens nesting deeper than it renders", () => {
		const deep = `${"<div>".repeat(200)}x${"</div>".repeat(200)}`;
		let depth = 0;
		let node = clean(deep).nodes[0];
		while (node && typeof node !== "string") {
			depth++;
			node = node.children[0];
		}
		expect(node).toBe("x");
		expect(depth).toBeLessThanOrEqual(32);
	});
});
