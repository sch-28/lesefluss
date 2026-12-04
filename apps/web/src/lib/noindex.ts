import { createMiddleware } from "@tanstack/react-start";

/** `LESEFLUSS_NOINDEX=true` (staging): robots.txt disallows everything and every response says noindex. */
export const isNoindex = (env: Record<string, string | undefined> = process.env) =>
	env.LESEFLUSS_NOINDEX === "true";

export const NOINDEX_HEADER = "noindex, nofollow, noarchive";

export function robotsTxt(siteUrl: string, noindex: boolean): string {
	if (noindex) return "User-agent: *\nDisallow: /\n";
	return `User-agent: *
Allow: /
Disallow: /api/
Disallow: /app/
Disallow: /admin

Sitemap: ${siteUrl}/sitemap.xml
`;
}

export const noindexMiddleware = createMiddleware().server(async ({ next }) => {
	if (!isNoindex()) return next();
	try {
		const result = await next();
		result.response.headers.set("X-Robots-Tag", NOINDEX_HEADER);
		return result;
	} catch (err) {
		if (err instanceof Response) err.headers.set("X-Robots-Tag", NOINDEX_HEADER);
		throw err;
	}
});
