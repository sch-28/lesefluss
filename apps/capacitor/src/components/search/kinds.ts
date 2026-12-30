import {
	BookMarked,
	Bookmark,
	BookOpen,
	Highlighter,
	type LucideIcon,
	TextQuote,
} from "lucide-react";
import type { SearchKind } from "@/services/search/library-search";

export const KIND_LABEL: Record<SearchKind, string> = {
	book: "Books",
	text: "Text in books",
	highlight: "Highlights and notes",
	bookmark: "Bookmarks",
	glossary: "Glossary",
};

/** In a book every hit is in that book. */
export const BOOK_KIND_LABEL: Record<SearchKind, string> = { ...KIND_LABEL, text: "Text" };

export const KIND_ICON: Record<SearchKind, LucideIcon> = {
	book: BookOpen,
	text: TextQuote,
	highlight: Highlighter,
	bookmark: Bookmark,
	glossary: BookMarked,
};
