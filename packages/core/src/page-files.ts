const MB = 1024 * 1024;

/**
 * The largest file of each page format the app imports and shows, measured in
 * spike LESE-262.22. Every cap stays below 2 GiB: the Android local server
 * reads ranges with int offsets.
 */
export const PAGE_FILE_CAPS = Object.freeze({
	pdf: 500 * MB,
});

export type PageFileFormat = keyof typeof PAGE_FILE_CAPS;

/** Text formats are read whole into memory, so they keep the older, smaller limit. */
export const TEXT_IMPORT_MAX_BYTES = 100 * MB;
