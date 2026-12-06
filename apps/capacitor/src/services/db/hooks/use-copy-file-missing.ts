import { useQuery } from "@tanstack/react-query";
import { useCallback } from "react";
import { isStorageFileMissing, type StoragePlace } from "../../connectors/streamed-book";
import type { Book } from "../schema";
import { storageFileKeys } from "./query-keys";

/** `missing` is null while a copy's file is looked up at its place, or when there is no place to look at. */
export function useCopyFileMissing(
	book: Book,
	place: StoragePlace | null,
): { missing: boolean | null; recheck: () => void } {
	const query = useQuery({
		queryKey: storageFileKeys.copyMissing(book.id, place?.connectorId ?? "", place?.path ?? ""),
		queryFn: () => (place ? isStorageFileMissing(book, place) : false),
		enabled: !!place,
		staleTime: 60_000,
	});
	const { refetch } = query;
	const hasPlace = !!place;
	const recheck = useCallback(() => {
		if (hasPlace) void refetch();
	}, [hasPlace, refetch]);
	return { missing: place ? (query.data ?? null) : null, recheck };
}
