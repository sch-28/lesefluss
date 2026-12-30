import { connectingDeviceSection } from "./connecting-device";
import { drawingSection } from "./drawing";
import { esp32BuildGuideSection } from "./esp32-build-guide";
import { gettingStartedSection } from "./getting-started";
import { importingBooksSection } from "./importing-books";
import { pdfTextSection } from "./pdf-text";
import { quickRsvpSection } from "./quick-rsvp";
import { searchSection } from "./search";
import type { DocsSection } from "./shared";
import { themesSection } from "./themes";
import { troubleshootingItems, troubleshootingSection } from "./troubleshooting";
import { yourStorageSection } from "./your-storage";

export const docsSections: DocsSection[] = [
	gettingStartedSection,
	importingBooksSection,
	yourStorageSection,
	themesSection,
	drawingSection,
	pdfTextSection,
	searchSection,
	quickRsvpSection,
	esp32BuildGuideSection,
	connectingDeviceSection,
	troubleshootingSection,
];

export type { DocsSection };
export { troubleshootingItems };
