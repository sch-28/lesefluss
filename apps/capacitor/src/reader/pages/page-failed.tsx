import { Button } from "@lesefluss/ui/button";
import { type PageFailReason, pageFailMessage, pageFailRetries } from "./page-fail";

// The page stays white in every theme, so its buttons keep light colours where the theme's would vanish.
const ON_PAGE =
	// ui-rules-allow: raw-colour -- on the always-white page
	"text-neutral-900 hover:bg-neutral-100 hover:text-neutral-900 dark:hover:bg-neutral-100";
// ui-rules-allow: raw-colour -- on the always-white page
const OUTLINED = "border-neutral-400 bg-white dark:border-neutral-400 dark:bg-white";

/** `onReadAsText` is null for a book without text. */
type Props = { reason: PageFailReason; onRetry: () => void; onReadAsText: (() => void) | null };

/** In place of a page that failed to draw: never a blank page. */
export function PageFailed({ reason, onRetry, onReadAsText }: Props) {
	return (
		// ui-rules-allow: raw-colour -- sits on the white page, which keeps its colours in every theme
		<div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center text-neutral-800">
			<p className="font-medium">{pageFailMessage(reason)}</p>
			<div className="pointer-events-auto flex flex-wrap justify-center gap-2">
				{pageFailRetries(reason) && (
					<Button variant="outline" className={`${ON_PAGE} ${OUTLINED}`} onClick={onRetry}>
						Try again
					</Button>
				)}
				{onReadAsText && (
					<Button variant="ghost" className={ON_PAGE} onClick={onReadAsText}>
						Read as text
					</Button>
				)}
			</div>
		</div>
	);
}
