import { Search } from "lucide-react";
import type { DocsSection } from "./shared";

function Content() {
	return (
		<div className="space-y-4 text-muted-foreground leading-relaxed">
			<p>
				<strong className="text-foreground">Search everywhere</strong> looks through your whole
				library at once: titles and authors, the words inside your books, and your highlights,
				notes, bookmarks and glossary.
			</p>

			<h4 className="font-semibold text-foreground">Opening it</h4>
			<ul className="list-inside list-disc space-y-2 text-sm">
				<li>
					Type in the Library's search box and pick{" "}
					<strong className="text-foreground">Search everywhere for "…"</strong>.
				</li>
				<li>
					In the library on a computer, press Ctrl+K (⌘K on a Mac) and choose{" "}
					<strong className="text-foreground">Search everywhere</strong>.
				</li>
			</ul>
			<p className="text-sm">
				Results come in groups you can filter by kind. Open one to go straight to that place in the
				book.
			</p>

			<h4 className="font-semibold text-foreground">Words inside your books</h4>
			<p className="text-sm">
				To find words in the books' text, the app builds an index on your device in the background.
				<strong className="text-foreground"> Settings → Search</strong> turns it on or off and shows
				how much of your library is searchable and how much space the index takes. Where a browser
				can't keep the index, titles, highlights, bookmarks and glossary are still searched.
			</p>
		</div>
	);
}

export const searchSection: DocsSection = {
	id: "search",
	title: "Search Everywhere",
	icon: Search,
	Content,
};
