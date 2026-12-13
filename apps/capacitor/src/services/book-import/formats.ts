import { Capacitor } from "@capacitor/core";

/** The file formats an import takes, as the import sheet and the drop overlay name them. Only the Android app converts a CBR. */
export const IMPORT_FORMATS_LINE = `TXT, EPUB, FB2, DOCX, MOBI, AZW3, HTML, PDF, ${Capacitor.getPlatform() === "android" ? "CBZ, CBR" : "CBZ"}, Markdown`;
