import { Link } from "@tanstack/react-router";
import { BookMarked } from "lucide-react";
import type { DocsSection } from "./shared";

const linkClass = "text-foreground underline decoration-border hover:decoration-foreground/50";

function Content() {
	return (
		<div className="space-y-4 text-muted-foreground leading-relaxed">
			<p>
				Lesefluss reads TXT, EPUB, FB2, DOCX, MOBI, AZW3, HTML, PDF, CBZ comics and Markdown. The
				Android app also reads CBR comics. EPUB is the best choice for novels, since chapters, table
				of contents and metadata come along. A file with DRM, a Kindle KFX file or a
				password-protected file can't be imported; the app says which it is.
			</p>

			<h4 className="font-semibold text-foreground">The Explore page</h4>
			<p className="text-sm">
				If you don't already have a book file lying around, open the{" "}
				<strong className="text-foreground">Explore</strong> tab in the app. It's integrated
				directly with{" "}
				<a
					href="https://www.gutenberg.org"
					target="_blank"
					rel="noopener noreferrer"
					className={linkClass}
				>
					Project Gutenberg
				</a>{" "}
				and{" "}
				<a
					href="https://standardebooks.org"
					target="_blank"
					rel="noopener noreferrer"
					className={linkClass}
				>
					Standard Ebooks
				</a>
				, so you can search, preview and add public-domain books with one tap.
			</p>

			<h4 className="font-semibold text-foreground">Importing your own files</h4>
			<ol className="list-inside list-decimal space-y-2 text-sm">
				<li>
					Tap <strong className="text-foreground">+</strong> on the Library screen.
				</li>
				<li>
					Choose <strong className="text-foreground">Import file</strong>, import several files or a
					whole folder at once, paste text, or{" "}
					<strong className="text-foreground">Import from URL</strong> for articles and web novels.
					You can also share a file from another app, or drop it onto the window on a computer.
				</li>
				<li>
					Text books open in the reader with their chapters; PDFs and comics open as pages, the way
					they were printed.
				</li>
			</ol>

			<h4 className="font-semibold text-foreground">Where your books live</h4>
			<p className="text-sm">
				A book's text, progress, highlights and notes are kept in the app on your device. Signed in,
				they sync to your other devices and the website through Lesefluss cloud. The book's file (a
				PDF, a comic, or the EPUB a text book came from) is stored on this device, in Lesefluss
				cloud or in one of your own storage connections. The book's details show where, and{" "}
				<strong className="text-foreground">Move</strong> puts it somewhere else. See{" "}
				<Link to="/docs" search={{ tab: "your-storage" }} className={linkClass}>
					Your storage
				</Link>{" "}
				for choosing where new books go.
			</p>
		</div>
	);
}

export const importingBooksSection: DocsSection = {
	id: "importing-books",
	title: "Importing Books",
	icon: BookMarked,
	Content,
};
