import { createFileRoute } from "@tanstack/react-router";
import { isNoindex, robotsTxt } from "~/lib/noindex";
import { SITE_URL } from "~/utils/seo";

export const Route = createFileRoute("/robots.txt")({
	server: {
		handlers: {
			GET: () =>
				new Response(robotsTxt(SITE_URL, isNoindex()), {
					headers: {
						"Content-Type": "text/plain; charset=utf-8",
						"Cache-Control": "public, max-age=3600",
					},
				}),
		},
	},
});
