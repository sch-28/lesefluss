import { Link } from "@tanstack/react-router";
import type { TextIndexCoverage } from "@/services/search/text-index";
import { formatCount } from "@/utils/format-number";
import { IS_BROWSER } from "@/utils/platform";

const NOTE = "m-0 text-muted-foreground text-sm";
const ACTION = "touch-hit font-medium text-primary underline";

/** Under the results: why book text was not searched, or not all of it. Nothing when all of it was. */
export function TextSearchNote({
	coverage,
	failed,
	onRetry,
}: {
	coverage: TextIndexCoverage | undefined;
	failed: boolean;
	onRetry: () => void;
}) {
	if (failed)
		return (
			<p className={NOTE} role="alert" data-testid="text-search-note">
				Search failed for the text inside books.{" "}
				<button type="button" className={ACTION} onClick={onRetry}>
					Try again
				</button>
			</p>
		);
	if (!coverage) return null;
	if (!coverage.available)
		return (
			<p className={NOTE} data-testid="text-search-note">
				{`Searching inside book text is not available ${IS_BROWSER ? "in this browser" : "on this device"}.`}
			</p>
		);
	if (!coverage.enabled)
		return (
			<p className={NOTE} data-testid="text-search-note">
				Book text search is off.{" "}
				<Link to="/tabs/settings/search" className={ACTION}>
					Turn it on
				</Link>
			</p>
		);
	const { books } = coverage.counts;
	if (books.searchable >= books.total) return null;
	return (
		<p className={NOTE} data-testid="text-search-note">
			Text searched in {formatCount(books.searchable)} of {formatCount(books.total)} books so far.
		</p>
	);
}
