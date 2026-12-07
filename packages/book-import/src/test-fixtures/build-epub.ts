import JSZip from "jszip";

function xmlEscape(s: string): string {
	return s
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&apos;");
}

export type FixtureChapter = {
	id: string;
	href: string;
	title?: string;
	body: string;
	/** Raw `<head>` children after the title, e.g. a stylesheet link. */
	head?: string;
	/** The chapter's whole file, replacing the generated XHTML wrapper. */
	raw?: string;
	/** OPF itemref `properties`, e.g. `rendition:layout-pre-paginated`. */
	spineProperties?: string;
};

export type FixtureNavPoint = {
	label: string;
	href: string;
	children?: FixtureNavPoint[];
};

/**
 * How the fixture declares its cover, exercising each branch of the cover
 * extraction fallback chain:
 * - `epub3-property`: manifest item with `properties="cover-image"`.
 * - `epub2-meta`: `<meta name="cover" content="id">` in metadata.
 * - `named-only`: a cover-named image with no property/meta (heuristic scan).
 * - `xhtml-wrapper`: a non-cover-named image embedded in a `cover.xhtml` page.
 */
export type FixtureCoverKind = "epub3-property" | "epub2-meta" | "named-only" | "xhtml-wrapper";

/** A body image shipped in the zip and declared in the manifest. */
export type FixtureImage = { href: string; base64: string; mediaType: string };

export type EpubFixture = {
	title?: string;
	creator?: string;
	/** `dc:language`. Pass null to omit the element entirely. */
	language?: string | null;
	/** Raw OPF `<metadata>` children, e.g. series meta. */
	extraMetadata?: string;
	chapters: FixtureChapter[];
	spineIds?: string[];
	navPoints?: FixtureNavPoint[];
	useEpub3Nav?: boolean;
	navHref?: string;
	cover?: FixtureCoverKind;
	images?: FixtureImage[];
	/** The folder the OPF and its files sit in, e.g. "OEBPS"; the zip root when unset. */
	opfDir?: string;
	/** Text files next to the OPF (stylesheets, fonts), each declared in the manifest. */
	files?: { href: string; text: string; mediaType: string }[];
	/** Files at a path from the zip root, not declared in the manifest (`META-INF/…`). */
	rootFiles?: { path: string; text: string }[];
	/** Raw children of the EPUB 3 nav body after the toc, e.g. a page-list nav. */
	navExtra?: string;
	/** Raw NCX children after the navMap, e.g. a `pageList`. */
	ncxExtra?: string;
	/** Raw NCX prolog between the XML declaration and the root, e.g. a DOCTYPE. */
	ncxProlog?: string;
	/** Raw `<spine>` attributes, e.g. `page-progression-direction="rtl"`. */
	spineAttributes?: string;
};

/** Solid 1200x100 PNG: a wide, short figure. Short on purpose: the reader specs
 *  assume the first chapter of the seed fixture fits the viewport at open. */
export const LANDSCAPE_PNG_BASE64 =
	"iVBORw0KGgoAAAANSUhEUgAABLAAAABkCAIAAAAZo16yAAACAUlEQVR42u3XMQEAAAzCMHTiXwg+tkRCv6YAAAC8FAkAAAAMIQAAAIYQAAAAQwgAAIAhBAAAwBACAABgCAEAADCEAAAAGEIAAAAMIQAAAIYQAAAAQwgAAIAhBAAAwBACAABgCAEAADCEAAAAGEIAAAAMIQAAAIYQAAAAQwgAAIAhBAAAwBACAABgCAEAADCEAAAAhhAAAABDCAAAgCEEAADAEAIAAGAIAQAAMIQAAAAYQgAAAAwhAAAAhhAAAABDCAAAgCEEAADAEAIAAGAIAQAAMIQAAAAYQgAAAAwhAAAAhhAAAABDCAAAgCEEAADAEAIAAGAIAQAAMIQAAAAYQgAAAEMIAACAIQQAAMAQAgAAYAgBAAAwhAAAABhCAAAADCEAAACGEAAAAEMIAACAIQQAAMAQAgAAYAgBAAAwhAAAABhCAAAADCEAAACGEAAAAEMIAACAIQQAAMAQAgAAYAgBAAAwhAAAABhCAAAADCEAAACGEAAAwBACAABgCAEAADCEAAAAGEIAAAAMIQAAAIYQAAAAQwgAAIAhBAAAwBACAABgCAEAADCEAAAAGEIAAAAMIQAAAIYQAAAAQwgAAIAhBAAAwBACAABgCAEAADCEAAAAGEIAAAAMIQAAAIYQAAAAQwgAAGAIAQAAMIQAAAAYQgAAAAwhAAAAhhAAAIArBuSsf3M/FbuUAAAAAElFTkSuQmCC";
/** Solid 800x2000 PNG: a portrait figure tall enough to own a page in page mode. */
export const PORTRAIT_PNG_BASE64 =
	"iVBORw0KGgoAAAANSUhEUgAAAyAAAAfQCAIAAAC1z6w1AAAdHUlEQVR42uzWIQEAAADCMOLQPyElkFuEq6cAAFxFAgAAgwUAYLAAAAwWAAAGCwDAYAEAGCwAAAwWAIDBAgAwWAAAGCwAAIMFAGCwAAAMFgAABgsAwGABABgsAAAMFgCAwQIAMFgAABgsAACDBQBgsAAAMFgAAAYLAMBgAQAYLAAADBYAgMECADBYAAAYLAAAgwUAYLAAADBYAAAGCwDAYAEAYLAAAAwWAIDBAgAwWAAAGCwAAIMFAGCwAAAwWAAABgsAwGABAGCwAAAMFgCAwQIAwGABABgsAACDBQBgsAAAMFgAAAYLAMBgAQBgsAAADBYAgMECAMBgAQAYLAAAgwUAYLAAADBYAAAGCwDAYAEAYLAAAAwWAIDBAgDAYAEAGCwAAIMFAIDBAgAwWAAABgsAwGABAGCwAAAMFgCAwQIAwGABABgsAACDBQCAwQIAMFgAAAYLAACDBQBgsAAADBYAgMECAMBgAQAYLAAAgwUAgMECADBYAAAGCwAAgwUAYLAAAAwWAAAGCwDAYAEAGCwAAIMFAIDBAgAwWAAABgsAAIMFAGCwAAAMFgAABgsAwGABABgsAACDBQCAwQIAMFgAAAYLAACDBQBgsAAADBYAAAYLAMBgAQAYLAAADBYAgMECADBYAAAGCwAAgwUAYLAAAAwWAAAGCwDAYAEAGCwAAAwWAIDBAgAwWAAAGCwAAIMFAGCwAAAMFgAABgsAwGABABgsAAAMFgCAwQIAMFgAABgsAACDBQBgsAAAMFgAAAYLAMBgAQAYLAAADBYAgMECADBYAAAYLAAAgwUAYLAAADBYAAAGCwDAYAEAGCwAAAwWAIDBAgAwWAAAGCwAAIMFAGCwAAAwWAAABgsAwGABAGCwAAAMFgCAwQIAMFgAABgsAACDBQBgsAAAMFgAAAYLAMBgAQBgsAAADBYAgMECAMBgAQAYLAAAgwUAYLAAADBYAAAGCwDAYAEAYLAAAAwWAIDBAgDAYAEAGCwAAIMFAIDBAgAwWAAABgsAwGABAGCwAAAMFgCAwQIAwGABABgsAACDBQCAwQIAMFgAAAYLAMBgAQBgsAAADBYAgMECAMBgAQAYLAAAgwUAgMECADBYAAAGCwAAgwUAYLAAAAwWAIDBAgDAYAEAGCwAAIMFAIDBAgAwWAAABgsAAIMFAGCwAAAMFgAABgsAwGABABgsAACDBQCAwQIAMFgAAAYLAACDBQBgsAAADBYAAAYLAMBgAQAYLAAADBYAgMECADBYAAAGCwAAgwUAYLAAAAwWAAAGCwDAYAEAGCwAAAwWAIDBAgAwWAAABksCAACDBQBgsAAADBYAAAYLAMBgAQAYLAAADBYAgMECADBYAAAYLAAAgwUAYLAAAAwWAAAGCwDAYAEAGCwAAAwWAIDBAgAwWAAAGCwAAIMFAGCwAAAwWAAABgsAwGABABgsAAAMFgCAwQIAMFgAABgsAACDBQBgsAAAMFgAAAYLAMBgAQBgsAAADBYAgMECADBYAAAYLAAAgwUAYLAAADBYAAAGCwDAYAEAYLAAAAwWAIDBAgDAYAEAGCwAAIMFAGCwAAAwWAAABgsAwGABAGCwAAAMFgCAwQIAwGABABgsAACDBQBgsAAAMFgAAAYLAMBgAQBgsAAADBYAgMECAMBgAQAYLAAAgwUAgMECADBYAAAGCwDAYAEAYLAAAAwWAIDBAgDAYAEAGCwAAIMFAIDBAgAwWAAABgsAAIMFAGCwAAAMFgCAwQIAwGABABgsAACDBQCAwQIAMFgAAAYLAACDBQBgsAAADBYAAAYLAMBgAQAYLAAAgwUAgMECADBYAAAGCwAAgwUAYLAAAAwWAAAGCwDAYAEAGCwAAIMFAIDBAgAwWAAABgsAAIMFAGCwAAAMFgAABgsAwGABABgsAAAMFgCAwQIAMFgAAAYLAACDBQBgsAAADBYAAAYLAMBgAQAYLAAADBYAgMECADBYAAAYLAAAgwUAYLAAAAwWAAAGCwDAYAEAGCwAAAwWAIDBAgAwWAAAGCwAAIMFAGCwAAAwWAAABgsAwGABABgsAAAMFgCAwQIAMFgAABgsAACDBQBgsAAAMFgAAAYLAMBgAQAYLAAADBYAgMECADBYAAAYLAAAgwUAYLAAADBYAAAGCwDAYAEAYLAAAAwWAIDBAgAwWAAAGCwAAIMFAGCwAAAwWAAABgsAwGABAGCwAAAMFgCAwQIAwGABABgsAACDBQBgsAAAMFgAAAYLAMBgAQBgsAAADBYAgMECAMBgAQAYLAAAgwUAgMECADBYAAAGCwDAYAEAYLAAAAwWAIDBAgDAYAEAGCwAAIMFAIDBAgAwWAAABgsAwGABAGCwAAAMFgCAwQIAwGABABgsAACDBQCAwQIAMFgAAAYLAACDBQBgsAAADBYAgMECAMBgAQAYLAAAgwUAgMECADBYAAAGCwAAgwUAYLAAAAwWAAAGCwDAYAEAGCwAAIMFAIDBAgAwWAAABgsAAIMFAGCwAAAMFgAABgsAwGABABgsAAAMFgCAwQIAMFgAAAYLAACDBQBgsAAADBYAAAYLAMBgAQAYLAAADBYAgMECADBYAAAGSwIAAIMFAGCwAAAMFgAABgsAwGABABgsAAAMFgCAwQIAMFgAABgsAACDBQBgsAAADBYAAAYLAMBgAQAYLAAADBYAgMECADBYAAAYLAAAgwUAYLAAADBYAAAGCwDAYAEAGCwAAAwWAIDBAgAwWAAAGCwAAIMFAGCwAAAwWAAABgsAwGABAGCwAAAMFgCAwQIAMFgAABgsAACDBQBgsAAAMFgAAAYLAMBgAQBgsAAADBYAgMECAMBgAQAYLAAAgwUAYLAAADBYAAAGCwDAYAEAYLAAAAwWAIDBAgDAYAEAGCwAAIMFAGCwAAAwWAAABgsAwGABAGCwAAAMFgCAwQIAwGABABgsAACDBQCAwQIAMFgAAAYLAMBgAQBgsAAADBYAgMECAMBgAQAYLAAAgwUAgMECADBYAAAGCwAAgwUAYLAAAAwWAIDBAgDAYAEAGCwAAIMFAIDBAgAwWAAABgsAAIMFAGCwAAAMFgAABgsAwGABABgsAACDBQCAwQIAMFgAAAYLAACDBQBgsAAADBYAAAYLAMBgAQAYLAAAgwUAgMECADBYAAAGCwAAgwUAYLAAAAwWAAAGCwDAYAEAGCwAAAwWAIDBAgAwWAAABgsAAIMFAGCwAAAMFgAABgsAwGABABgsAAAMFgCAwQIAMFgAABgsAACDBQBgsAAADBYAAAYLAMBgAQAYLAAADBYAgMECADBYAAAYLAAAgwUAYLAAADBYAAAGCwDAYAEAGCwAAAwWAIDBAgAwWAAAGCwAAIMFAGCwAAAwWAAABgsAwGABABgsAAAMFgCAwQIAMFgAABgsAACDBQBgsAAAMFgAAAYLAMBgAQBgsAAADBYAgMECADBYAAAYLAAAgwUAYLAAADBYAAAGCwDAYAEAYLAAAAwWAIDBAgDAYAEAGCwAAIMFAGCwAAAwWAAABgsAwGABAGCwAAAMFgCAwQIAwGABABgsAACDBQCAwQIAMFgAAAYLAMBgAQBgsAAADBYAgMECAMBgAQAYLAAAgwUAgMECADBYAAAGCwDAYAEAYLAAAAwWAIDBAgDAYAEAGCwAAIMFAIDBAgAwWAAABgsAAIMFAGCwAAAMFgCAwQIAwGABABgsAACDBQCAwQIAMFgAAAYLAACDBQBgsAAADBYAAAYLAMBgAQAYLAAAgwUAgMECADBYAAAGCwAAgwUAYLAAAAwWAAAGCwDAYAEAGCwAAAwWAIDBAgAwWAAABgsAAIMFAGCwAAAMFgAABgsAwGABABgsAAAMFgCAwQIAMFgAAAZLAgAAgwUAYLAAAAwWAAAGCwDAYAEAGCwAAAwWAIDBAgAwWAAAGCwAAIMFAGCwAAAMFgAABgsAwGABABgsAAAMFgCAwQIAMFgAABgsAACDBQBgsAAAMFgAAAYLAMBgAQAYLAAADBYAgMECADBYAAAYLAAAgwUAYLAAADBYAAAGCwDAYAEAYLAAAAwWAIDBAgAwWAAAGCwAAIMFAGCwAAAwWAAABgsAwGABAGCwAAAMFgCAwQIAwGABABgsAACDBQBgsAAAMFgAAAYLAMBgAQBgsAAADBYAgMECAMBgAQAYLAAAgwUAYLAAADBYAAAGCwDAYAEAYLAAAAwWAIDBAgDAYAEAGCwAAIMFAIDBAgAwWAAABgsAwGABAGCwAAAMFgCAwQIAwGABABgsAACDBQCAwQIAMFgAAAYLAACDBQBgsAAADBYAgMECAMBgAQAYLAAAgwUAgMECADBYAAAGCwAAgwUAYLAAAAwWAAAGCwDAYAEAGCwAAIMFAIDBAgAwWAAABgsAAIMFAGCwAAAMFgAABgsAwGABABgsAACDBQCAwQIAMFgAAAYLAACDBQBgsAAADBYAAAYLAMBgAQAYLAAADBYAgMECADBYAAAGCwAAgwUAYLAAAAwWAAAGCwDAYAEAGCwAAAwWAIDBAgAwWAAAGCwAAIMFAGCwAAAMFgAABgsAwGABABgsAAAMFgCAwQIAMFgAABgsAACDBQBgsAAAMFgAAAYLAMBgAQAYLAAADBYAgMECADBYAAAYLAAAgwUAYLAAADBYAAAGCwDAYAEAGCwAAAwWAIDBAgAwWAAAGCwAAIMFAGCwAAAwWAAABgsAwGABAGCwAAAMFgCAwQIAMFgAABgsAACDBQBgsAAAMFgAAAYLAMBgAQBgsAAADBYAgMECAMBgAQAYLAAAgwUAYLAAADBYAAAGCwDAYAEAYLAAAAwWAIDBAgDAYAEAGCwAAIMFAIDBAgAwWAAABgsAwGABAGCwAAAMFgCAwQIAwGABABgsAACDBQCAwQIAMFgAAAYLAMBgAQBgsAAADBYAgMECAMBgAQAYLAAAgwUAgMECADBYAAAGCwAAgwUAYLAAAAwWAIDBAgDAYAEAGCwAAIMFAIDBAgAwWAAABgsAAIMFAGCwAAAMFgAABgsAwGABABgsAACDBQCAwQIAMFgAAAYLAACDBQBgsAAADBYAAAYLAMBgAQAYLAAADBYAgMECADBYAAAGCwAAgwUAYLAAAAwWAAAGCwDAYAEAGCwAAAwWAIDBAgAwWAAABksCAACDBQBgsAAADBYAAAYLAMBgAQAYLAAADBYAgMECADBYAAAYLAAAgwUAYLAAAAwWAAAGCwDAYAEAGCwAAAwWAIDBAgAwWAAAGCwAAIMFAGCwAAAwWAAABgsAwGABABgsAAAMFgCAwQIAMFgAABgsAACDBQBgsAAAMFgAAAYLAMBgAQBgsAAADBYAgMECADBYAAAYLAAAgwUAYLAAADBYAAAGCwDAYAEAYLAAAAwWAIDBAgDAYAEAGCwAAIMFAGCwAAAwWAAABgsAwGABAGCwAAAMFgCAwQIAwGABABgsAACDBQBgsAAAMFgAAAYLAMBgAQBgsAAADBYAgMECAMBgAQAYLAAAgwUAgMECADBYAAAGCwDAYAEAYLAAAAwWAIDBAgDAYAEAGCwAAIMFAIDBAgAwWAAABgsAAIMFAGCwAAAMFgCAwQIAwGABABgsAACDBQCAwQIAMFgAAAYLAACDBQBgsAAADBYAAAYLAMBgAQAYLAAAgwUAgMECADBYAAAGCwAAgwUAYLAAAAwWAAAGCwDAYAEAGCwAAIMFAIDBAgAwWAAABgsAAIMFAGCwAAAMFgAABgsAwGABABgsAAAMFgCAwQIAMFgAAAYLAACDBQBgsAAADBYAAAYLAMBgAQAYLAAADBYAgMECADBYAAAYLAAAgwUAYLAAAAwWAAAGCwDAYAEAGCwAAAwWAIDBAgAwWAAAGCwAAIMFAGCwAAAwWAAABgsAwGABABgsAAAMFgCAwQIAMFgAABgsAACDBQBgsAAAMFgAAAYLAMBgAQAYLAAADBYAgMECADBYAAAYLAAAgwUAYLAAADBYAAAGCwDAYAEAYLAAAAwWAIDBAgAwWAAAGCwAAIMFAGCwAAAwWAAABgsAwGABAGCwAAAMFgCAwQIAwGABABgsAACDBQBgsAAAMFgAAAYLAMBgAQBgsAAADBYAgMECAMBgAQAYLAAAgwUAgMECADBYAAAGCwDAYAEAYLAAAAwWAIDBAgDAYAEAGCwAAIMFAIDBAgAwWAAABgsAwGABAGCwAAAMFgCAwQIAwGABABgsAACDBQCAwQIAMFgAAAYLAACDBQBgsAAADBYAgMECAMBgAQAYLAAAgwUAgMECADBYAAAGCwAAgwUAYLAAAAwWAAAGCwDAYAEAGCwAAIMFAIDBAgAwWAAABgsAAIMFAGCwAAAMFgAABgsAwGABABgsAAAMFgCAwQIAMFgAAAYLAACDBQBgsAAADBYAAAYLAMBgAQAYLAAADBYAgMECADBYAAAGSwIAAIMFAGCwAAAMFgAABgsAwGABABgsAAAMFgCAwQIAMFgAABgsAACDBQBgsAAADBYAAAYLAMBgAQAYLAAADBYAgMECADBYAAAYLAAAgwUAYLAAADBYAAAGCwDAYAEAGCwAAAwWAIDBAgAwWAAAGCwAAIMFAGCwAAAwWAAABgsAwGABAGCwAAAMFgCAwQIAMFgAABgsAACDBQBgsAAAMFgAAAYLAMBgAQBgsAAADBYAgMECAMBgAQAYLAAAgwUAYLAAADBYAAAGCwDAYAEAYLAAAAwWAIDBAgDAYAEAGCwAAIMFAGCwAAAwWAAABgsAwGABAGCwAAAMFgCAwQIAwGABABgsAACDBQCAwQIAMFgAAAYLAMBgAQBgsAAADBYAgMECAMBgAQAYLAAAgwUAgMECADBYAAAGCwAAgwUAYLAAAAwWAIDBAgDAYAEAGCwAAIMFAIDBAgAwWAAABgsAAIMFAGCwAAAMFgAABgsAwGABABgsAACDBQCAwQIAMFgAAAYLAACDBQBgsAAADBYAAAYLAMBgAQAYLAAAgwUAgMECADBYAAAGCwAAgwUAYLAAAAwWAAAGCwDAYAEAGCwAAAwWAIDBAgAwWAAABgsAAIMFAGCwAAAMFgAABgsAwGABABgsAAAMFgCAwQIAMFgAABgsAACDBQBgsAAADBYAAAYLAMBgAQAYLAAADBYAgMECADBYAAAYLAAAgwUAYLAAADBYAAAGCwDAYAEAGCwAAAwWAIDBAgAwWAAAGCwAAIMFAGCwAAAwWAAABgsAwGABABgsAAAMFgCAwQIAMFgAABgsAACDBQBgsAAAMFgAAAYLAMBgAQBgsAAADBYAgMECADBYAAAYLAAAgwUAYLAAADBYAAAGCwDAYAEAYLAAAAwWAIDBAgDAYAEAGCwAAIMFAGCwAAAwWAAABgsAwGABAGCwAAAMFgCAwQIAwGABABgsAACDBQCAwQIAMFgAAAYLAMBgAQBgsAAADBYAgMECAMBgAQAYLAAAgwUAgMECADBYAAAGCwDAYAEAYLAAAAwWAIDBAgDAYAEAGCwAAIMFAIDBAgAwWAAABgsAAIMFAGCwAAAMFgCAwQIAwGABABgsAACDBQCAwQIAMFgAAAYLAACDBQBgsAAADBYAAAYLAMBgAQAYLAAAgwUAgMECADBYAAAGCwAAgwUAYLAAAAwWAAAGCwDAYAEAGCwAAAwWAIDBAgAwWAAABgsAAIMFAGCwAAAMFgAABgsAwGABABgsAAAMFgCAwQIAMFgAAAZLAgAAgwUAYLAAAAwWAAAGCwDAYAEAGCwAAAwWAIDBAgAwWAAAGCwAAIMFAGCwAAAMFgAABgsAwGABABgsAAAMFgCAwQIAMFgAABgsAACDBQBgsAAAMFgAAAYLAMBgAQAYLAAADBYAgMECADBYAAAYLAAAgwUAYLAAADBYAAAGCwDAYAEAYLAAAAwWAIDBAgAwWAAAGCwAAIMFAGCwAAAwWAAABgsAwGABAGCwAAAMFgCAwQIAwGABABgsAACDBQBgsAAAMFgAAAYLAMBgAQBgsAAADBYAgMECAMBgAQAYLAAAgwUAYLAAADBYAAAGCwDAYAEAYLAAAAwWAIDBAgDAYAEAGCwAAIMFAIDBAgAwWAAABgsAwGABAGCwAAAMFgCAwQIAwGABABgsAACDBQCAwQIAMFgAAAYLAACDBQBgsAAADBYAgMECAMBgAQAYLAAAgwUAgMECADBYAAAGCwAAgwUAYLAAAAwWAAAGCwDAYAEAGCwAAIMFAIDBAgAwWAAABgsAAIMFAGCwAAAMFgAABgsAwGABABgsAACDBQCAwQIAMFgAAAYLAACDBQBgsAAADBYAAAYLAMBgAQAYLAAADBYAgMECADBYAAAGCwAAgwUAYLAAAAwWAAAGCwDAYAEAGCwAAAwWAIDBAgAwWAAAGCwAAIMFAGCwAAAMFgAABgsAwGABABgsAAAMFgCAwQIAMFgAABgsAACDBQBgsAAAMFgAAAYLAMBgAQAYLAAADBYAgMECADBYAAAYLAAAgwUAYLAAADBYAAAGCwDAYAEAGCwAAAwWAIDBAgAwWAAAGCwAAIMFAGCwAAAwWAAABgsAwGABAGCwAAAMFgCAwQIAMFgAABgsAACDBQBgsAAAMFgAAAYLAMBgAQBgsAAADBYAgMECAMBgAQAYLAAAgwUAYLAAADBYAAAGCwDAYAEAYLAAAAwWAIDBAgDAYAEAGCwAAIMFAIDBAgAwWAAABgsAwGABAGCwAAAMFgCAwQIAwGABABgsAACDBQCAwQIAMFgAAAYLAMBgAQBgsAAADNbarWMBAAAAAGH+1hFksCF0BQBgsAAAMFgAAAYLAMBgAQBgsAAADBYAgMECAMBgAQAYLAAAgwUAYLAAADBYAAAGCwDAYAEAYLAAAAwWAIDBAgDAYAEAGCwAAIMFAIDBAgAwWAAABgsAwGABAGCwAAAMFgCAwQIAwGABABgsAACDBQCAwQIAMFgAAAYLAACDBQBgsAAADBYAgMECAMBgAQAYLAAAgwUAgMECADBYAAAGCwAAgwUAYLAAAAwWAIDBkgAAwGABABgsAACDBQCAwQIAMFgAAAYLAACDBQBgsAAADBYAAAYLAMBgAQAYLAAAgwUAgMECADBYAAAGCwAAgwUAYLAAAAwWAAAGCwDAYAEAGCwAAAwWAIDBAgAwWAAABgsAAIMFAGCwAAAMFgAABgsAwGABABgsAAAMFgCAwQIAMFgAABgsAACDBQBgsAAADBYAAAYLAMBgAQAYLAAADBYAgMECADBYAAAYLAAAgwUAYLAAADBYAAAGCwDAYAEAGCwAAAwWAIDBAgAwWAAAGCwAAIMFAGCwAAAwWAAABgsAwGABABgsAAAMFgCAwQIAMFgAABgsAACDBQBgsAAAMFgAAAYLAMBgAQBgsAAADBYAgMECADBYAAAYLAAAgwUAYLAAADBYAAAGCwDAYAEAYLAAAAwWAIDBAgDAYAEAGCwAAIMFAGCwAAAwWAAABgsAwGABAGCwAAAMFgCAwQIAwGABABgsAACDBQCAwQIAMFgAAAYLAMBgAQBgsAAADBYAgMECAMBgAQAYLAAAgwUAgMECADBYAAAGCwDAYAEAYLAAAAwWAIDBAgDAYAEAGCwAAIMFAIDBAgAwWAAABgsAAIMFAGCwAAAMFgCAwQIAwGABABgsAACDBQCAwQIAMFgAAAYLAACDBQBgsAAADBYAAAYLAMBgAQAYLAAAgwUAgMECADBYAAAGCwAAgwUAYLAAAAwWAAAGCwDAYAEAGCwAAAwWAIDBAgAwWAAABgsAAIMFAGCwAAAMFgAABgsAwGABABgsAAAMFgCAwQIAMFgAAAYLAACDBQBgsAAADBYAAAYLAMBgAQAYLAAADBYAgMECADBYAAAYLAAAgwUAYLAAAAwWAAAGCwDAYAEAGCwAAAwWAIDBAgAwWAAAGCwAAIMFAGCwAAAwWAAABgsAwGABABgsAAAMFgCAwQIAMFgAABgsAACDBQBgsAAAOAFVc1uvxaHu0gAAAABJRU5ErkJggg==";

/** 1x1 transparent PNG. */
const TINY_PNG_BASE64 =
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

function xhtml(title: string, body: string, head = ""): string {
	return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>${xmlEscape(title)}</title>${head}</head><body>${body}</body></html>`;
}

function ncxNavPoints(points: FixtureNavPoint[], counter = { n: 0 }): string {
	return points
		.map((p) => {
			counter.n += 1;
			const id = `np${counter.n}`;
			const inner = p.children?.length ? ncxNavPoints(p.children, counter) : "";
			return `<navPoint id="${id}" playOrder="${counter.n}"><navLabel><text>${xmlEscape(p.label)}</text></navLabel><content src="${xmlEscape(p.href)}"/>${inner}</navPoint>`;
		})
		.join("");
}

function navOlItems(points: FixtureNavPoint[]): string {
	return points
		.map((p) => {
			const inner = p.children?.length ? `<ol>${navOlItems(p.children)}</ol>` : "";
			return `<li><a href="${xmlEscape(p.href)}">${xmlEscape(p.label)}</a>${inner}</li>`;
		})
		.join("");
}

function addCover(
	zip: JSZip,
	kind: FixtureCoverKind,
	root: string,
): { items: string; meta: string; guide: string } {
	if (kind === "xhtml-wrapper") {
		zip.file(`${root}images/frontpic.png`, TINY_PNG_BASE64, { base64: true });
		zip.file(
			`${root}cover.xhtml`,
			`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Cover</title></head>
<body><img src="images/frontpic.png" alt="Cover"/></body></html>`,
		);
		return {
			items: `<item id="frontpic" href="images/frontpic.png" media-type="image/png"/>
<item id="coverpage" href="cover.xhtml" media-type="application/xhtml+xml"/>`,
			meta: "",
			guide: `<guide><reference type="cover" title="Cover" href="cover.xhtml"/></guide>`,
		};
	}

	zip.file(`${root}images/cover.png`, TINY_PNG_BASE64, { base64: true });
	const id = kind === "named-only" ? "coverimage" : "cover-img";
	const properties = kind === "epub3-property" ? ' properties="cover-image"' : "";
	const meta = kind === "epub2-meta" ? `<meta name="cover" content="${id}"/>` : "";
	return {
		items: `<item id="${id}" href="images/cover.png" media-type="image/png"${properties}/>`,
		meta,
		guide: "",
	};
}

function buildZip(fixture: EpubFixture): JSZip {
	const zip = new JSZip();
	const root = fixture.opfDir ? `${fixture.opfDir}/` : "";
	zip.file("mimetype", "application/epub+zip", { compression: "STORE" });
	zip.file(
		"META-INF/container.xml",
		`<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
<rootfiles><rootfile full-path="${root}content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`,
	);

	for (const c of fixture.chapters) {
		zip.file(root + c.href, c.raw ?? xhtml(c.title ?? c.id, c.body, c.head));
	}
	for (const f of fixture.files ?? []) zip.file(root + f.href, f.text);
	for (const f of fixture.rootFiles ?? []) zip.file(f.path, f.text);
	for (const img of fixture.images ?? []) {
		zip.file(root + img.href, img.base64, { base64: true });
	}

	const useNav = fixture.useEpub3Nav === true;
	const navHref = fixture.navHref ?? "nav.xhtml";
	const navPoints =
		fixture.navPoints ?? fixture.chapters.map((c) => ({ label: c.title ?? c.id, href: c.href }));

	const cover = fixture.cover
		? addCover(zip, fixture.cover, root)
		: { items: "", meta: "", guide: "" };

	const manifest = [
		...fixture.chapters.map(
			(c) =>
				`<item id="${xmlEscape(c.id)}" href="${xmlEscape(c.href)}" media-type="application/xhtml+xml"/>`,
		),
		useNav
			? `<item id="nav" href="${xmlEscape(navHref)}" media-type="application/xhtml+xml" properties="nav"/>`
			: `<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>`,
		cover.items,
		...(fixture.images ?? []).map(
			(img, i) =>
				`<item id="img${i}" href="${xmlEscape(img.href)}" media-type="${xmlEscape(img.mediaType)}"/>`,
		),
		...(fixture.files ?? []).map(
			(f, i) =>
				`<item id="file${i}" href="${xmlEscape(f.href)}" media-type="${xmlEscape(f.mediaType)}"/>`,
		),
	]
		.filter(Boolean)
		.join("\n");

	const spineIds = fixture.spineIds ?? fixture.chapters.map((c) => c.id);
	const spineProps = new Map(fixture.chapters.map((c) => [c.id, c.spineProperties]));
	const spine = spineIds
		.map((id) => {
			const props = spineProps.get(id);
			return `<itemref idref="${xmlEscape(id)}"${props ? ` properties="${xmlEscape(props)}"` : ""}/>`;
		})
		.join("\n");
	const spineAttr = `${useNav ? "" : ' toc="ncx"'}${fixture.spineAttributes ? ` ${fixture.spineAttributes}` : ""}`;

	zip.file(
		`${root}content.opf`,
		`<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="bookid" version="${useNav ? "3.0" : "2.0"}">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
<dc:identifier id="bookid">urn:test:fixture</dc:identifier>
<dc:title>${xmlEscape(fixture.title ?? "Test")}</dc:title>
<dc:creator>${xmlEscape(fixture.creator ?? "Tester")}</dc:creator>
${fixture.language === null ? "" : `<dc:language>${xmlEscape(fixture.language ?? "en")}</dc:language>`}
${cover.meta}
${fixture.extraMetadata ?? ""}
</metadata>
<manifest>${manifest}</manifest>
<spine${spineAttr}>${spine}</spine>
${cover.guide}
</package>`,
	);

	if (useNav) {
		zip.file(
			root + navHref,
			`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<head><title>TOC</title></head>
<body><nav epub:type="toc" id="toc"><ol>${navOlItems(navPoints)}</ol></nav>${fixture.navExtra ?? ""}</body></html>`,
		);
	} else {
		zip.file(
			`${root}toc.ncx`,
			`<?xml version="1.0" encoding="utf-8"?>${fixture.ncxProlog ?? ""}
<ncx version="2005-1" xmlns="http://www.daisy.org/z3986/2005/ncx/">
<head><meta content="urn:test" name="dtb:uid"/></head>
<docTitle><text>${xmlEscape(fixture.title ?? "Test")}</text></docTitle>
<navMap>${ncxNavPoints(navPoints)}</navMap>${fixture.ncxExtra ?? ""}
</ncx>`,
		);
	}

	return zip;
}

export async function buildEpub(fixture: EpubFixture): Promise<ArrayBuffer> {
	return buildZip(fixture).generateAsync({ type: "arraybuffer" });
}

export async function buildEpubBuffer(fixture: EpubFixture): Promise<Buffer> {
	return buildZip(fixture).generateAsync({ type: "nodebuffer" });
}

/**
 * Reproducer for the Golden Son content-loss bug: EPUB2 chapter files with `.htm`
 * extension and self-closed page anchors (`<a id="pageN"/>`) at the heading and
 * mid-paragraph positions that triggered HTML5's adoption-agency reshuffle in
 * Chromium WebView, dropping ~85% of chapter content before the xhtml-mime fix.
 */
export function strayAnchorFixture(): EpubFixture {
	// Images at every placement the importer supports, so the reader specs run
	// with figures in the DOM: chapter art in a heading, a block between
	// paragraphs, one inside a paragraph, a page of its own before chapter 1
	// and a trailing one after chapter 2. None of them adds text.
	const ch = (n: number) =>
		`<h1 class="chapter"><a id="p${n}a"/><a id="p${n}b"/>${n}</h1>` +
		`<h1 class="chapter2"><img alt="Chapter art ${n}" src="images/art.png"/></h1>` +
		`<h1 class="subchapter"><strong>TITLE ${n}</strong></h1>` +
		`<p class="nonindent">Chapter ${n} opening paragraph anchors the scene.</p>` +
		`<p class="indent">Chapter ${n} second paragraph develops <a id="p${n}c"/>the moment with an embedded anchor.</p>` +
		`<p class="indent"><a id="p${n}d"/>"Chapter ${n} third paragraph with leading anchor."</p>` +
		`<div class="figure"><img alt="Plate ${n}" src="images/plate.png"/></div>` +
		`<p class="indent">Chapter ${n} fourth paragraph continues here.</p>` +
		`<p class="indent"><img alt="" src="images/ornament.png"/><a id="p${n}e"/>Chapter ${n} fifth paragraph also leads with an anchor.</p>` +
		`<p class="indent">Chapter ${n} sixth paragraph closes <a id="p${n}f"/>the chapter completely.</p>` +
		(n === 2 ? `<div class="figure"><img alt="The end" src="images/plate.png"/></div>` : "");
	return {
		title: "Stray Anchor Test",
		images: [
			{ href: "images/art.png", base64: LANDSCAPE_PNG_BASE64, mediaType: "image/png" },
			{ href: "images/plate.png", base64: LANDSCAPE_PNG_BASE64, mediaType: "image/png" },
			{ href: "images/ornament.png", base64: TINY_PNG_BASE64, mediaType: "image/png" },
			{ href: "images/map.png", base64: LANDSCAPE_PNG_BASE64, mediaType: "image/png" },
		],
		chapters: [
			{ id: "map", href: "map.htm", body: `<div><img alt="Map" src="images/map.png"/></div>` },
			{ id: "c1", href: "c1.htm", body: ch(1) },
			{ id: "c2", href: "c2.htm", body: ch(2) },
		],
		navPoints: [
			{ label: "1: First", href: "c1.htm" },
			{ label: "2: Second", href: "c2.htm" },
		],
	};
}

/** The same fixture with every image removed; the text must not depend on them. */
export function withoutImages(fixture: EpubFixture): EpubFixture {
	return {
		...fixture,
		images: [],
		chapters: fixture.chapters.map((c) => ({
			...c,
			body: c.body.replace(/<(img|image)\b[^>]*>/g, ""),
		})),
	};
}

/** Two chapters, each with one external hyperlink and one in-content anchor that
 *  must be dropped (only http/https is captured). */
export function linkFixture(): EpubFixture {
	return {
		title: "Hyperlink Test",
		chapters: [
			{
				id: "c1",
				href: "c1.xhtml",
				title: "One",
				body: '<p>Read the <a href="https://example.com/docs">documentation</a> now.</p>',
			},
			{
				id: "c2",
				href: "c2.xhtml",
				title: "Two",
				body: '<p>See <a href="#note">this note</a> and <a href="https://other.org/x">another link</a> here.</p>',
			},
		],
	};
}

/**
 * Body images in every position the importer must handle: a map on an
 * image-only page before the first chapter, chapter art in a heading, Kindle
 * twins in a wrapper div, an image inside a paragraph, a reused image, an SVG
 * `<image>`, and a trailing image after the last paragraph.
 */
export function imageFixture(): EpubFixture {
	return {
		title: "Image Test",
		images: [
			{ href: "images/map.png", base64: TINY_PNG_BASE64, mediaType: "image/png" },
			{ href: "images/ch1.png", base64: TINY_PNG_BASE64, mediaType: "image/png" },
			{ href: "images/orn.png", base64: TINY_PNG_BASE64, mediaType: "image/png" },
		],
		chapters: [
			{
				id: "map",
				href: "text/map.xhtml",
				title: "Map",
				body: '<div><img src="../images/map.png" alt="The map"/></div>',
			},
			{
				id: "c1",
				href: "text/c1.xhtml",
				title: "One",
				body:
					'<h1><img src="../images/ch1.png" alt="1 Dawn"/></h1>' +
					'<div class="squeeze"><img src="../images/orn.png" alt=""/><img src="../images/orn.png" alt=""/></div>' +
					"<p>First paragraph here.</p>" +
					'<p><img src="../images/orn.png" alt="drop"/>Second paragraph here.</p>',
			},
			{
				id: "c2",
				href: "text/c2.xhtml",
				title: "Two",
				body:
					"<p>Third paragraph here.</p>" +
					'<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><image xlink:href="../images/map.png"/></svg>',
			},
		],
		navPoints: [
			{ label: "One", href: "text/c1.xhtml" },
			{ label: "Two", href: "text/c2.xhtml" },
		],
	};
}
