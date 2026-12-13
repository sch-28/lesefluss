import { BookMarked, Bookmark, BookOpen, Highlighter, type LucideIcon } from "lucide-react";
import type { SearchKind } from "@/services/search/library-search";

export const KIND_LABEL: Record<SearchKind, string> = {
	book: "Books",
	highlight: "Highlights and notes",
	bookmark: "Bookmarks",
	glossary: "Glossary",
};

export const KIND_ICON: Record<SearchKind, LucideIcon> = {
	book: BookOpen,
	highlight: Highlighter,
	bookmark: Bookmark,
	glossary: BookMarked,
};
