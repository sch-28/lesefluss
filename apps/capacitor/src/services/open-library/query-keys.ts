export const openLibraryKeys = {
	search: (query: string, fallback: string | null) =>
		["open-library", "search", query, fallback] as const,
	description: (workId: string) => ["open-library", "description", workId] as const,
	thumbnail: (coverId: number) => ["open-library", "thumbnail", coverId] as const,
};
