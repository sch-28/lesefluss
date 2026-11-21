import { createFileRoute } from "@tanstack/react-router";
import { cors } from "~/lib/cors-middleware";
import { checkLimit, getClientKey } from "~/lib/rate-limit";
import { readerFlagsFromEnv } from "~/lib/reader-flags";

/** Which reader opens which book (LESE-92.11); public, so it works without an account. */
const READER_FLAGS = readerFlagsFromEnv(process.env.READER_FLAGS);

export const Route = createFileRoute("/api/reader-flags")({
	server: {
		middleware: [cors],
		handlers: {
			GET: async ({ request }) => {
				const { ok, retryAfter } = checkLimit(`reader-flags:${getClientKey(request)}`, {
					max: 60,
					windowMs: 60_000,
				});
				if (!ok) {
					return Response.json(
						{ error: "Too many requests" },
						{
							status: 429,
							headers: retryAfter ? { "Retry-After": String(retryAfter) } : undefined,
						},
					);
				}
				return Response.json(READER_FLAGS, {
					headers: { "Cache-Control": "private, max-age=300" },
				});
			},
		},
	},
});
