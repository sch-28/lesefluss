/** A phone has room for the state's name only, beside the header's icons or the row's buttons. */
export function BrowsingTitle() {
	return (
		<>
			Browsing<span className="max-sm:hidden"> · not saved</span>
		</>
	);
}
