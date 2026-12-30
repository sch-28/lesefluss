/**
 * Where "Export with drawings" fetches the font of a note in a script the app does not ship
 * (Arabic, CJK, Devanagari, …): fontsource's Noto faces on jsDelivr, each pinned by version and
 * hash. The web and desktop CSPs allow this path and nothing else on the host, which serves any npm package.
 */
export const EXPORT_FONT_SOURCE = "https://cdn.jsdelivr.net/fontsource/fonts/";
