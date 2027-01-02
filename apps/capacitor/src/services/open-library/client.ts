import { OPEN_LIBRARY_COVERS, OPEN_LIBRARY_SEARCH, OPEN_LIBRARY_WORKS } from "@lesefluss/core";
import { z } from "zod";
import { anySignal } from "../authed-fetch";

export type OpenLibraryMatch = {
	/** The work's id, as in `OL27448W`. */
	workId: string;
	title: string;
	authors: string[];
	year: number | null;
	coverId: number | null;
	/** The edition the search found fitting best, often the one in the book's own language. */
	edition: { title: string; coverId: number | null } | null;
};

/** Open Library turned the request down for now. */
export class OpenLibraryBusyError extends Error {}

const TIMEOUT_MS = 10_000;
const MAX_MATCHES = 5;
const FIELDS =
	"key,title,author_name,first_publish_year,cover_i,editions,editions.title,editions.cover_i";

// A missing cover is absent, 0 or -1.
const CoverId = z
	.number()
	.int()
	.optional()
	.catch(undefined)
	.transform((id) => (id !== undefined && id > 0 ? id : null));

const DocSchema = z.object({
	key: z.string().regex(/^\/works\/OL\d+W$/),
	title: z.string().trim().min(1),
	author_name: z.array(z.string()).catch([]),
	first_publish_year: z.number().optional().catch(undefined),
	cover_i: CoverId,
	editions: z
		.object({ docs: z.array(z.object({ title: z.string().trim().min(1), cover_i: CoverId })) })
		.optional()
		.catch(undefined),
});

const SearchSchema = z.object({ docs: z.array(z.unknown()) });

/** Only the query or an id leaves the device: no cookies, no referrer, nothing that names the user. */
async function ask(url: string, signal?: AbortSignal): Promise<Response> {
	const timeout = AbortSignal.timeout(TIMEOUT_MS);
	const res = await fetch(url, {
		signal: signal ? anySignal([signal, timeout]) : timeout,
		credentials: "omit",
		referrerPolicy: "no-referrer",
	});
	if (res.status === 429 || res.status === 503)
		throw new OpenLibraryBusyError(`Open Library is busy (${res.status})`);
	return res;
}

export async function searchOpenLibrary(
	query: string,
	signal?: AbortSignal,
): Promise<OpenLibraryMatch[]> {
	const params = new URLSearchParams({ q: query, limit: String(MAX_MATCHES), fields: FIELDS });
	const res = await ask(`${OPEN_LIBRARY_SEARCH}?${params}`, signal);
	// A query it cannot take, such as one that is too short.
	if (res.status === 422) return [];
	if (!res.ok) throw new Error(`Open Library search failed (${res.status})`);
	const { docs } = SearchSchema.parse(await res.json());
	return docs.flatMap((doc) => {
		const parsed = DocSchema.safeParse(doc);
		if (!parsed.success) return [];
		const { key, title, author_name, first_publish_year, cover_i, editions } = parsed.data;
		const edition = editions?.docs[0];
		return [
			{
				workId: key.slice("/works/".length),
				title,
				authors: author_name,
				year: first_publish_year ?? null,
				coverId: cover_i,
				edition: edition ? { title: edition.title, coverId: edition.cover_i } : null,
			},
		];
	});
}

const WorkSchema = z.object({
	description: z
		.union([z.string(), z.object({ value: z.string() }).transform(({ value }) => value)])
		.optional()
		.catch(undefined),
});

/** The work's description as Open Library holds it, in its own markup; null without one. */
export async function fetchOpenLibraryDescription(
	workId: string,
	signal?: AbortSignal,
): Promise<string | null> {
	const res = await ask(`${OPEN_LIBRARY_WORKS}${workId}.json`, signal);
	if (res.status === 404) return null;
	if (!res.ok) throw new Error(`Open Library work failed (${res.status})`);
	return WorkSchema.parse(await res.json()).description ?? null;
}

/** A cover picture, `M` for a thumbnail or `L` for the book; null when there is none. */
export async function fetchOpenLibraryCover(
	coverId: number,
	size: "M" | "L",
	signal?: AbortSignal,
): Promise<Blob | null> {
	const res = await ask(`${OPEN_LIBRARY_COVERS}${coverId}-${size}.jpg?default=false`, signal);
	if (res.status === 404) return null;
	if (!res.ok) throw new Error(`Open Library cover failed (${res.status})`);
	const image = await res.blob();
	// Android's WebView answers with the type twice, "image/jpeg, image/jpeg", which no decoder takes.
	return image.slice(0, image.size, image.type.split(",")[0]);
}

export const openLibraryWorkUrl = (workId: string) => `${OPEN_LIBRARY_WORKS}${workId}`;
