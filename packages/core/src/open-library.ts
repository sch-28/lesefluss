/** Open Library, the Internet Archive's book catalogue: what "Find details" asks. */
export const OPEN_LIBRARY_SEARCH = "https://openlibrary.org/search.json";
/** A work's description: this path, then the work's id and ".json". */
export const OPEN_LIBRARY_WORKS = "https://openlibrary.org/works/";
/** A cover picture by its id. */
export const OPEN_LIBRARY_COVERS = "https://covers.openlibrary.org/b/id/";

/**
 * The only paths the web and desktop CSPs open for it. A cover request is redirected to
 * the Archive's download path and from there to whichever of its machines holds the
 * file, so those hosts are needed too.
 */
export const OPEN_LIBRARY_CONNECT_SRC = [
	OPEN_LIBRARY_SEARCH,
	OPEN_LIBRARY_WORKS,
	OPEN_LIBRARY_COVERS,
	"https://archive.org/download/",
	"https://*.archive.org",
] as const;
