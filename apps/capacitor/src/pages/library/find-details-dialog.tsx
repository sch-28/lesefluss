import { Button } from "@lesefluss/ui/button";
import { Input, InputHitArea } from "@lesefluss/ui/input";
import { Label } from "@lesefluss/ui/label";
import { cn } from "@lesefluss/ui/utils";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, BookOpen, ChevronRight, ExternalLink, Loader2, Search } from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Modal } from "@/components/modal";
import { prepareBookCoverImage } from "@/services/covers/collection-cover-image";
import {
	fetchOpenLibraryCover,
	fetchOpenLibraryDescription,
	OpenLibraryBusyError,
	type OpenLibraryMatch,
	openLibraryWorkUrl,
	searchOpenLibrary,
} from "@/services/open-library/client";
import { openLibraryKeys } from "@/services/open-library/query-keys";
import { FIELD_LIMITS } from "./book-fields";
import {
	changedFields,
	cleanDescription,
	cleanTitle,
	type DetailField,
	foundDetails,
	isTickedByDefault,
	type OwnDetails,
	searchQueryOf,
} from "./find-details";

export type PickedDetails = {
	title?: string;
	author?: string;
	description?: string;
	cover?: string;
};

// Asked once per opened app: the answers do not change while a book is edited. Offline fails at
// once instead of waiting for a connection.
const LOOKUP = {
	staleTime: Number.POSITIVE_INFINITY,
	retry: false,
	refetchOnWindowFocus: false,
	networkMode: "always",
} as const;

/** The room the matches take, so a slow answer never moves the dialog. */
const RESULTS = "h-[min(22rem,45dvh)] overflow-y-auto";

const failureText = (error: unknown) =>
	error instanceof OpenLibraryBusyError
		? "Open Library is busy. Try again in a moment."
		: navigator.onLine
			? "Open Library did not answer. Try again."
			: "You are offline. Connect to search Open Library.";

/** The "Find details" button and its dialog: looks the book up in Open Library and puts what the reader ticks into the form. */
export function FindDetails({
	own,
	cover,
	onApply,
}: {
	own: OwnDetails;
	/** The cover shown now, beside the found one. */
	cover: string | null;
	onApply: (details: PickedDetails) => void;
}) {
	const [isOpen, setOpen] = useState(false);
	return (
		<div className="flex flex-col items-end gap-1">
			<Button variant="outline" size="sm" className="text-foreground" onClick={() => setOpen(true)}>
				<Search />
				Find details
			</Button>
			<p className="m-0 text-muted-foreground text-xs">Searches Open Library</p>
			<FindDetailsDialog
				isOpen={isOpen}
				onClose={() => setOpen(false)}
				own={own}
				cover={cover}
				onApply={(details) => {
					onApply(details);
					setOpen(false);
				}}
			/>
		</div>
	);
}

function FindDetailsDialog({
	isOpen,
	onClose,
	...props
}: {
	isOpen: boolean;
	onClose: () => void;
	own: OwnDetails;
	cover: string | null;
	onApply: (details: PickedDetails) => void;
}) {
	return (
		<Modal
			open={isOpen}
			onOpenChange={(open) => {
				if (!open) onClose();
			}}
			title="Find details"
			description="Searches Open Library, the Internet Archive's book catalogue."
			contentClassName="sm:max-w-lg"
		>
			<Steps {...props} />
		</Modal>
	);
}

type Terms = { title: string; author: string };

/** Mounted while the dialog is open, so each opening starts from the form as it is. */
function Steps({
	own,
	cover,
	onApply,
}: {
	own: OwnDetails;
	cover: string | null;
	onApply: (details: PickedDetails) => void;
}) {
	const [terms, setTerms] = useState<Terms>(() => ({
		title: cleanTitle(own.title),
		author: own.author ?? "",
	}));
	const [match, setMatch] = useState<OpenLibraryMatch | null>(null);
	return match ? (
		<Compare
			match={match}
			terms={terms}
			own={own}
			cover={cover}
			onBack={() => setMatch(null)}
			onApply={onApply}
		/>
	) : (
		<Matches terms={terms} onSearch={setTerms} onPick={setMatch} />
	);
}

function Matches({
	terms,
	onSearch,
	onPick,
}: {
	terms: Terms;
	onSearch: (terms: Terms) => void;
	onPick: (match: OpenLibraryMatch) => void;
}) {
	const id = useId();
	const [title, setTitle] = useState(terms.title);
	const [author, setAuthor] = useState(terms.author);
	const asked = searchQueryOf(terms.title, terms.author);
	const { data, error, isFetching, refetch } = useQuery({
		queryKey: openLibraryKeys.search(asked?.query ?? "", asked?.fallback ?? null),
		queryFn: async ({ signal }) => {
			if (!asked) return [];
			const found = await searchOpenLibrary(asked.query, signal);
			if (found.length > 0 || !asked.fallback) return found;
			return searchOpenLibrary(asked.fallback, signal);
		},
		enabled: asked !== null,
		...LOOKUP,
	});
	const submit = (e: FormEvent) => {
		e.preventDefault();
		// The dialog renders inside the edit page's React tree, whose form must not save.
		e.stopPropagation();
		if (title === terms.title && author === terms.author) void (error && refetch());
		else onSearch({ title, author });
	};
	return (
		<div className="flex flex-col gap-4">
			<form className="flex flex-col gap-3" onSubmit={submit}>
				<div className="grid gap-3 sm:grid-cols-2">
					<div className="flex min-w-0 flex-col gap-2">
						<Label htmlFor={`${id}-title`}>Title</Label>
						<InputHitArea>
							<Input
								id={`${id}-title`}
								value={title}
								maxLength={FIELD_LIMITS.title}
								onChange={(e) => setTitle(e.target.value)}
							/>
						</InputHitArea>
					</div>
					<div className="flex min-w-0 flex-col gap-2">
						<Label htmlFor={`${id}-author`}>Author</Label>
						<InputHitArea>
							<Input
								id={`${id}-author`}
								value={author}
								maxLength={FIELD_LIMITS.author}
								onChange={(e) => setAuthor(e.target.value)}
							/>
						</InputHitArea>
					</div>
				</div>
				<Button
					type="submit"
					variant="secondary"
					className="sm:self-end"
					disabled={!searchQueryOf(title, author)}
				>
					<Search />
					Search
				</Button>
			</form>
			<div className={RESULTS} aria-live="polite" aria-busy={isFetching}>
				{isFetching ? (
					<Notice>
						<Loader2 className="size-5 animate-spin" aria-hidden />
						Searching…
					</Notice>
				) : error ? (
					<Notice>{failureText(error)}</Notice>
				) : !asked ? (
					<Notice>Type a title to search for.</Notice>
				) : data?.length ? (
					<ul className="m-0 flex list-none flex-col p-0" aria-label="Matches">
						{data.map((match) => (
							<li key={match.workId}>
								<MatchRow match={match} terms={terms} onPick={() => onPick(match)} />
							</li>
						))}
					</ul>
				) : (
					<Notice>No match. Try fewer words, or only the title.</Notice>
				)}
			</div>
		</div>
	);
}

function MatchRow({
	match,
	terms,
	onPick,
}: {
	match: OpenLibraryMatch;
	terms: Terms;
	onPick: () => void;
}) {
	const { title, coverId } = foundDetails(match, terms);
	return (
		<button
			type="button"
			onClick={onPick}
			className="flex w-full items-center gap-3 rounded-lg p-2 text-left transition-colors hover:bg-muted"
		>
			<Thumbnail coverId={coverId} className="w-12" />
			<span className="flex min-w-0 flex-1 flex-col gap-1">
				<span className="line-clamp-2 font-medium text-sm [overflow-wrap:anywhere]">{title}</span>
				<span className="flex gap-1 text-muted-foreground text-xs">
					<span className="truncate">{match.authors.slice(0, 2).join(", ")}</span>
					{match.year !== null && <span className="shrink-0">{match.year}</span>}
				</span>
				{title !== match.title && (
					<span className="truncate text-muted-foreground text-xs">{match.title}</span>
				)}
			</span>
			<ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
		</button>
	);
}

function Compare({
	match,
	terms,
	own,
	cover,
	onBack,
	onApply,
}: {
	match: OpenLibraryMatch;
	terms: Terms;
	own: OwnDetails;
	cover: string | null;
	onBack: () => void;
	onApply: (details: PickedDetails) => void;
}) {
	const details = foundDetails(match, terms);
	const description = useQuery({
		queryKey: openLibraryKeys.description(match.workId),
		queryFn: ({ signal }) => fetchOpenLibraryDescription(match.workId, signal),
		...LOOKUP,
	});
	const found = { ...details, description: cleanDescription(description.data ?? null) };
	const fields = changedFields(found, own);
	const [picks, setPicks] = useState<Partial<Record<DetailField, boolean>>>({});
	const isPicked = (field: DetailField) => picks[field] ?? isTickedByDefault(field, own);
	const picked = fields.filter(isPicked);
	const [isApplying, setApplying] = useState(false);
	// A description still on its way would be left out without a word.
	const isBusy = isApplying || description.isFetching;
	const [failure, setFailure] = useState<string | null>(null);
	const leaving = useRef(new AbortController());
	useEffect(() => {
		const controller = new AbortController();
		leaving.current = controller;
		return () => controller.abort();
	}, []);

	const apply = async () => {
		const { signal } = leaving.current;
		setFailure(null);
		const values: PickedDetails = {};
		if (picked.includes("title")) values.title = found.title.slice(0, FIELD_LIMITS.title);
		if (picked.includes("author") && found.author)
			values.author = found.author.slice(0, FIELD_LIMITS.author);
		if (picked.includes("description") && found.description) values.description = found.description;
		if (picked.includes("cover") && found.coverId !== null) {
			setApplying(true);
			const image = await loadCover(found.coverId, signal);
			if (signal.aborted) return;
			setApplying(false);
			if (!image.ok) {
				setFailure(image.reason);
				return;
			}
			values.cover = image.image;
		}
		onApply(values);
	};

	const row = (field: DetailField, label: string, now: ReactNode, next: ReactNode) =>
		fields.includes(field) && (
			<DetailRow
				label={label}
				isPicked={isPicked(field)}
				onPick={(isOn) => setPicks((was) => ({ ...was, [field]: isOn }))}
				now={now}
				next={next}
			/>
		);

	return (
		<div className="flex flex-col gap-4">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<Button variant="ghost" size="sm" className="-ml-2" onClick={onBack}>
					<ArrowLeft />
					All matches
				</Button>
				<Button variant="ghost" size="sm" className="-mr-2" asChild>
					<a
						href={openLibraryWorkUrl(match.workId)}
						target="_blank"
						rel="noopener noreferrer"
						title="View on Open Library"
					>
						Open Library
						<ExternalLink />
					</a>
				</Button>
			</div>
			<div className={RESULTS}>
				{row("title", "Title", own.title || null, found.title)}
				{row("author", "Author", own.author, found.author)}
				{row(
					"cover",
					"Cover",
					<Picture src={cover} className="w-16" />,
					<Thumbnail coverId={found.coverId} className="w-16" />,
				)}
				{row(
					"description",
					"Description",
					own.description && <span className="line-clamp-4">{own.description}</span>,
					<span className="line-clamp-6 whitespace-pre-line">{found.description}</span>,
				)}
				{description.isFetching ? (
					<p className="m-0 flex items-center gap-2 py-3 text-muted-foreground text-sm">
						<Loader2 className="size-4 animate-spin" aria-hidden />
						Loading the description…
					</p>
				) : description.error ? (
					<p className="m-0 flex items-center justify-between gap-2 py-3 text-muted-foreground text-sm">
						The description could not be loaded.
						<Button variant="outline" size="sm" onClick={() => void description.refetch()}>
							Try again
						</Button>
					</p>
				) : (
					fields.length === 0 && <Notice>Your book already has these details.</Notice>
				)}
			</div>
			{failure && (
				<p role="alert" className="m-0 text-destructive text-sm">
					{failure}
				</p>
			)}
			<div className="flex flex-col items-stretch gap-2 sm:flex-row-reverse sm:items-center sm:justify-between">
				<Button onClick={() => void apply()} disabled={picked.length === 0 || isBusy}>
					{isBusy && <Loader2 className="animate-spin" />}
					Use selected
				</Button>
				<p className="m-0 text-center text-muted-foreground text-xs sm:text-left">
					{description.isFetching
						? "Loading the description…"
						: "Goes into the form. Nothing changes until you save."}
				</p>
			</div>
		</div>
	);
}

async function loadCover(coverId: number, signal: AbortSignal) {
	try {
		const image = await fetchOpenLibraryCover(coverId, "L", signal);
		if (image) return await prepareBookCoverImage(image);
	} catch {
		// Told below, like a picture that is gone.
	}
	return {
		ok: false as const,
		reason: "The cover could not be loaded. Try again, or untick it to use the rest.",
	};
}

function DetailRow({
	label,
	isPicked,
	onPick,
	now,
	next,
}: {
	label: string;
	isPicked: boolean;
	onPick: (isOn: boolean) => void;
	now: ReactNode;
	next: ReactNode;
}) {
	const valuesId = useId();
	return (
		<label className="flex min-h-11 cursor-pointer gap-3 border-border border-b py-3 text-sm last:border-b-0">
			<input
				type="checkbox"
				checked={isPicked}
				onChange={(e) => onPick(e.target.checked)}
				aria-label={`Use this ${label.toLowerCase()}`}
				aria-describedby={valuesId}
				className="mt-0.5 size-4 shrink-0 accent-primary"
			/>
			<span className="flex min-w-0 flex-1 flex-col gap-1">
				<span className="font-medium">{label}</span>
				<span
					id={valuesId}
					className="grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(7rem,100%),1fr))] gap-3 [overflow-wrap:anywhere]"
				>
					<span className="min-w-0 text-muted-foreground">
						<span className="block text-xs">Now</span>
						{now || "None"}
					</span>
					<span className="min-w-0">
						<span className="block text-muted-foreground text-xs">Open Library</span>
						{next}
					</span>
				</span>
			</span>
		</label>
	);
}

const Notice = ({ children }: { children: ReactNode }) => (
	<p className="m-0 flex h-full flex-col items-center justify-center gap-2 px-4 text-center text-muted-foreground text-sm">
		{children}
	</p>
);

/** Fetched and drawn as a data URL: the policies let pictures load from nowhere else. */
function Thumbnail({ coverId, className }: { coverId: number | null; className: string }) {
	const { data } = useQuery({
		queryKey: openLibraryKeys.thumbnail(coverId ?? 0),
		queryFn: async ({ signal }) => {
			const image = coverId === null ? null : await fetchOpenLibraryCover(coverId, "M", signal);
			return image ? dataUrlOf(image) : null;
		},
		enabled: coverId !== null,
		...LOOKUP,
	});
	return <Picture src={data ?? null} className={className} />;
}

function dataUrlOf(image: Blob): Promise<string> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(String(reader.result));
		reader.onerror = () => reject(reader.error);
		reader.readAsDataURL(image);
	});
}

function Picture({ src, className }: { src: string | null; className: string }) {
	return (
		<span
			className={cn(
				"flex aspect-[2/3] shrink-0 items-center justify-center overflow-hidden rounded-md border border-border bg-muted",
				className,
			)}
		>
			{src ? (
				<img src={src} alt="" draggable={false} className="size-full object-cover" />
			) : (
				<BookOpen className="size-5 text-muted-foreground" aria-hidden />
			)}
		</span>
	);
}
