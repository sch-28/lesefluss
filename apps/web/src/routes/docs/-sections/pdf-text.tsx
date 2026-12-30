import { FileText } from "lucide-react";
import type { DocsSection } from "./shared";

function Content() {
	return (
		<div className="space-y-4 text-muted-foreground leading-relaxed">
			<p>
				Most PDFs carry their text along with the printed page. In those, Lesefluss lets you work
				with the words while you still see the page as it was printed.
			</p>

			<h4 className="font-semibold text-foreground">Selecting and highlighting</h4>
			<ul className="list-inside list-disc space-y-2 text-sm">
				<li>
					Long-press a word, or drag over the text with a mouse. Drag the handles to take in more.
				</li>
				<li>
					The bar that appears offers <strong className="text-foreground">Highlight</strong>,{" "}
					<strong className="text-foreground">Note</strong> and the other actions you know from text
					books. Highlights and notes show in the Highlights tab of{" "}
					<strong className="text-foreground">Contents and annotations</strong> and in library
					search.
				</li>
			</ul>

			<h4 className="font-semibold text-foreground">Searching the book</h4>
			<p className="text-sm">
				<strong className="text-foreground">Search in book</strong> in the reader's header or its{" "}
				<strong className="text-foreground">⋯</strong> menu finds words on the pages and marks them
				where they are printed.
			</p>

			<h4 className="font-semibold text-foreground">Scanned PDFs</h4>
			<p className="text-sm">
				A scanned PDF is only pictures of pages, without text. There's nothing to select or search;
				the app says when a part of the page isn't linked to text. You can still draw on it, the
				Marker included.
			</p>
		</div>
	);
}

export const pdfTextSection: DocsSection = {
	id: "pdf-text",
	title: "PDF Text and Highlights",
	icon: FileText,
	Content,
};
