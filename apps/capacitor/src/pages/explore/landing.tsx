import { useQuery } from "@tanstack/react-query";
import type React from "react";
import { useMemo, useState } from "react";
import { PageBody } from "@/components/page-body";
import {
	type CatalogSearchResult,
	getLanding,
	getRandomShelf,
} from "../../services/catalog/client";
import { catalogKeys } from "../../services/catalog/query-keys";
import type { SearchResult } from "../../services/serial-scrapers";
import { useIsOnline } from "../../services/social/cache";
import { describeLoadError, ErrorState } from "../_shared/load-states";
import BrowseRow from "./browse-row";
import type { ExploreSearch } from "./explore-search";
import Hero from "./hero";
import Shelf from "./shelf";
import { HeroSkeleton, ShelfSkeleton } from "./skeletons";
import TrendingWebNovels from "./trending-web-novels";
import WebNovelsSection from "./web-novels-section";

const HERO_SIZE = 6;
/** Enough that the row fills a wide desktop window; the strip scrolls past it (LESE-359). */
const RANDOM_SHELF_SIZE = 12;
const LANDING_STALE_TIME_MS = 10 * 60 * 1000;

/** The server reports a failed shelf by name; this shelf renders its own error. */
const SHELF_FAILED = new Error("Shelf failed to load");

type Props = {
	lang: string;
	onOpen: (result: CatalogSearchResult) => void;
	onOpenWebNovel: (result: SearchResult) => void;
	/** Opens results for a shelf's "See all". */
	onBrowse: (search: ExploreSearch) => void;
	onBrowseTags: () => void;
	/** Shelves that know the reader, placed right under the hero. */
	personalShelves?: React.ReactNode;
	/**
	 * Until the local data that decides the personal shelves is read, nothing goes
	 * below them: shelves added above loaded content would push it down.
	 */
	isPersonalPending?: boolean;
};

const ExploreLanding: React.FC<Props> = ({
	lang,
	onOpen,
	onOpenWebNovel,
	onBrowse,
	onBrowseTags,
	personalShelves,
	isPersonalPending = false,
}) => {
	const [shuffleNonce, setShuffleNonce] = useState(0);

	const landingQuery = useQuery({
		queryKey: catalogKeys.landing(lang),
		queryFn: ({ signal }) => getLanding(lang, signal),
		staleTime: LANDING_STALE_TIME_MS,
	});
	const randomQuery = useQuery({
		queryKey: catalogKeys.randomShelf(lang, "se", shuffleNonce),
		queryFn: ({ signal }) =>
			getRandomShelf({ count: RANDOM_SHELF_SIZE, lang, source: "se" }, signal),
	});

	const data = landingQuery.data;
	const isOnline = useIsOnline();
	// Every section below needs the network, the personal shelves too; without it each
	// would stack its own error, so one message stands in for all of them until a retry gets through.
	const isUnreachable =
		!isOnline ||
		(landingQuery.isError && !data && describeLoadError(landingQuery.error, isOnline) !== "server");
	const failed = new Set(data?.failed ?? []);
	const retryLanding = () => landingQuery.refetch();
	const catalogShelf = (
		key: string,
		title: string,
		books: CatalogSearchResult[] | undefined,
		seeAll: ExploreSearch,
	) => (
		<Shelf
			key={key}
			title={title}
			books={books ?? []}
			onOpen={onOpen}
			onSeeAll={() => onBrowse(seeAll)}
			error={failed.has(key) ? SHELF_FAILED : undefined}
			isLoading={failed.has(key) && landingQuery.isFetching}
			onRetry={retryLanding}
		/>
	);

	const heroBooks = useMemo(
		() =>
			data ? (data.classics.length > 0 ? data.classics : data.featured_se).slice(0, HERO_SIZE) : [],
		[data],
	);

	if (isUnreachable) {
		return (
			<PageBody width="grid">
				<ErrorState
					page
					error={landingQuery.error}
					onRetry={() => {
						void landingQuery.refetch();
						void randomQuery.refetch();
					}}
				/>
			</PageBody>
		);
	}

	return (
		<PageBody width="grid" belowToolbar>
			<BrowseRow
				lang={lang}
				onGenreTap={(genre) => onBrowse({ genre })}
				onBrowseTags={onBrowseTags}
			/>

			{landingQuery.isPending ? (
				<HeroSkeleton />
			) : landingQuery.isError && !data ? (
				<ErrorState error={landingQuery.error} onRetry={retryLanding} className="mb-6" />
			) : (
				heroBooks.length > 0 && <Hero books={heroBooks} onOpen={onOpen} />
			)}

			{!isPersonalPending && (
				<>
					{personalShelves}

					{/* Web novels stay together and high; each half loads and fails on its own. */}
					<TrendingWebNovels onOpen={onOpenWebNovel} />
					<WebNovelsSection />

					{/* Held in the catalog shelves' own slot: skeletons above the personal
			    shelves pushed those down, then let them jump up on load. */}
					{landingQuery.isPending && (
						<>
							<ShelfSkeleton />
							<ShelfSkeleton />
							<ShelfSkeleton />
						</>
					)}
					{data && (
						<>
							{data.recently_added &&
								catalogShelf("recently_added", "Recently added", data.recently_added, {
									scope: "catalog",
									sort: "recent",
								})}
							{catalogShelf("most_read", "Most read", data.most_read, {
								scope: "catalog",
								sort: "popular",
							})}
							{catalogShelf("featured_se", "New from Standard Ebooks", data.featured_se, {
								source: "standard_ebooks",
								sort: "recent",
							})}
							{data.genres.map((g) =>
								catalogShelf(`genre:${g.id}`, g.label, g.books, { genre: g.id }),
							)}
						</>
					)}

					<Shelf
						title="Random picks"
						books={randomQuery.data?.results ?? []}
						onOpen={onOpen}
						onSeeAll={() => onBrowse({ source: "standard_ebooks" })}
						onShuffle={() => setShuffleNonce((n) => n + 1)}
						isShuffling={randomQuery.isFetching}
						isLoading={randomQuery.isPending}
						error={randomQuery.isError ? randomQuery.error : undefined}
						onRetry={() => randomQuery.refetch()}
					/>
				</>
			)}
		</PageBody>
	);
};

export default ExploreLanding;
