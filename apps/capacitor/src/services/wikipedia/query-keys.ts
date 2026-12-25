export const wikipediaKeys = {
	all: ["wikipedia"] as const,
	summary: (text: string, edition: string) => ["wikipedia", "summary", edition, text] as const,
};
