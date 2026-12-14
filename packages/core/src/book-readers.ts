import { z } from "zod";
import { CONNECTOR_ID_PATTERN } from "./sync";

export const BOOK_ID_PATTERN = /^[0-9a-f]{8}$/;
export const BOOK_READERS_MAX = 500;

/**
 * A friend who reads one of the owner's books from her file: a copy of it, or
 * a shared list that names its place. `reaches` lists the owner's connections
 * shared with this friend, so a move there keeps her reading. `readsCloud`:
 * her copy came from a buddy read she is still in, so it may read the owner's
 * file in Lesefluss cloud; absent from an older server, which counts as no.
 */
export const BookReaderSchema = z.object({
	userId: z.string().min(1).max(100),
	name: z.string().max(200),
	reaches: z.array(z.string().regex(CONNECTOR_ID_PATTERN)).max(200),
	readsCloud: z.boolean().optional(),
});
export type BookReader = z.infer<typeof BookReaderSchema>;

/** GET /api/sync/books/:id/readers, answered only to the book's owner. */
export const BookReadersAnswerSchema = z.object({
	readers: z.array(BookReaderSchema).max(BOOK_READERS_MAX),
});
export type BookReadersAnswer = z.infer<typeof BookReadersAnswerSchema>;
