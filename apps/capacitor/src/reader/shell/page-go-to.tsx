import { useId, useState } from "react";
import type { Spread } from "../pages/layout/spread-plan";
import { pageLabel, pageShortLabel, spreadLabel, spreadShortLabel } from "../pages/page-label";
import { parsePageNumber } from "./page-slider";

type Props = {
	page: number;
	pageCount: number;
	onGoTo: (page: number) => void;
	/** The spread shown, when double page shows two. */
	spread?: Spread | null;
};

/** The bar's "12 / 200"; a tap opens a field to type a page number, Enter goes there. */
export function PageGoTo({ page, pageCount, onGoTo, spread = null }: Props) {
	const pair = spread?.length === 2 ? spread : null;
	const [typed, setTyped] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const errorId = useId();
	const close = () => {
		setTyped(null);
		setError(null);
	};
	if (typed === null)
		return (
			<button
				type="button"
				className="min-h-11 rounded-full px-3 tabular-nums hover:bg-muted"
				aria-label={`${pair ? spreadLabel(pair[0], pair[1], pageCount) : pageLabel(page, pageCount)}, go to page`}
				onClick={() => setTyped("")}
			>
				{pair ? spreadShortLabel(pair[0], pair[1], pageCount) : pageShortLabel(page, pageCount)}
			</button>
		);
	const submit = () => {
		const goTo = parsePageNumber(typed, pageCount);
		if (!goTo) return close();
		if ("error" in goTo) return setError(goTo.error);
		close();
		onGoTo(goTo.page);
	};
	return (
		<span className="flex flex-col items-center gap-1">
			<input
				// biome-ignore lint/a11y/noAutofocus: the field opens on the user's tap, to type at once
				autoFocus
				className="h-11 w-28 rounded-lg border border-input bg-transparent px-3 text-center text-base tabular-nums outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive"
				inputMode="numeric"
				enterKeyHint="go"
				aria-label="Go to page"
				placeholder={`1-${pageCount}`}
				value={typed}
				aria-invalid={error !== null}
				aria-describedby={error ? errorId : undefined}
				onChange={(event) => {
					setTyped(event.target.value);
					setError(null);
				}}
				onKeyDown={(event) => {
					if (event.key === "Enter") submit();
					else if (event.key === "Escape") close();
					else return;
					event.preventDefault();
					event.stopPropagation();
				}}
				onBlur={() => error === null && close()}
			/>
			{error && (
				<span id={errorId} role="alert" className="text-destructive">
					{error}
				</span>
			)}
		</span>
	);
}
