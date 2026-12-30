import { Button } from "@lesefluss/ui/button";
import { Input, InputHitArea } from "@lesefluss/ui/input";
import { useId, useState } from "react";

export type GoToPercent = { word: number } | { error: string } | null;

/** A typed percent ("42", "42.5", "42,5 %") as the word that far into the book, an error, or null while empty. */
export function parsePercent(text: string, wordCount: number): GoToPercent {
	const typed = text.trim().replace(/%$/, "").trim().replace(",", ".");
	if (typed === "") return null;
	const percent = Number(typed);
	if (!/^\d+(\.\d+)?$/.test(typed) || percent > 100)
		return { error: "Type a percent from 0 to 100" };
	if (wordCount <= 0) return { word: 0 };
	return { word: Math.min(wordCount - 1, Math.floor((percent / 100) * wordCount)) };
}

type Props = { wordCount: number; onGoTo: (word: number) => void };

/** A percent field for the contents sheet; going there is a jump like a chapter's. */
export function PercentGoTo({ wordCount, onGoTo }: Props) {
	const [typed, setTyped] = useState("");
	const inputId = useId();
	const errorId = useId();
	const goTo = parsePercent(typed, wordCount);
	const error = goTo && "error" in goTo ? goTo.error : null;
	return (
		<form
			className="flex flex-col gap-1"
			onSubmit={(event) => {
				event.preventDefault();
				if (!goTo || "error" in goTo) return;
				setTyped("");
				onGoTo(goTo.word);
			}}
		>
			<div className="flex flex-wrap items-center gap-2">
				<label htmlFor={inputId} className="text-muted-foreground text-sm">
					Go to
				</label>
				<InputHitArea className="relative">
					<Input
						id={inputId}
						className="h-11 w-24 pr-7 tabular-nums"
						inputMode="decimal"
						enterKeyHint="go"
						aria-label="Go to percent"
						placeholder="0-100"
						value={typed}
						aria-invalid={error !== null}
						aria-describedby={error ? errorId : undefined}
						onChange={(event) => setTyped(event.target.value)}
					/>
					<span
						className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-muted-foreground"
						aria-hidden
					>
						%
					</span>
				</InputHitArea>
				<Button type="submit" variant="outline" disabled={!goTo || error !== null}>
					Go
				</Button>
			</div>
			{error && (
				<span id={errorId} role="alert" className="text-destructive text-sm">
					{error}
				</span>
			)}
		</form>
	);
}
