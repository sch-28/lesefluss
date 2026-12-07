import { useLocation, useNavigate } from "@tanstack/react-router";
import { BookText, Trash2 } from "lucide-react";
import type React from "react";
import { useLayoutEffect, useRef, useState } from "react";
import { ActionSheet } from "../../components/action-sheet";
import { ConfirmDialog } from "../../components/confirm-dialog";
import { queryHooks } from "../../services/db/hooks";
import { getBook } from "../../services/db/queries/books";
import type { Series } from "../../services/db/schema";

type SerialRef = Pick<Series, "id" | "title">;

/** Details and delete for one web-novel serial. */
export const SerialActions: React.FC<{
	serial: SerialRef | null;
	onClose: () => void;
}> = ({ serial, onClose }) => {
	const [deleting, setDeleting] = useState<SerialRef | null>(null);
	const deleteSeries = queryHooks.useDeleteSeries();
	const navigate = useNavigate();
	const location = useLocation();
	// The menu and the dialog both close before focus would return, so it goes back to the row's button by hand.
	const trigger = useRef<HTMLElement | null>(null);
	useLayoutEffect(() => {
		if (serial && document.activeElement instanceof HTMLElement) {
			trigger.current = document.activeElement;
		}
	}, [serial]);
	const returnFocus = (event: Event) => {
		if (!trigger.current?.isConnected) return;
		event.preventDefault();
		trigger.current.focus();
	};

	const confirmDelete = async () => {
		if (!deleting) return;
		const target = deleting;
		setDeleting(null);
		// Asked before the delete: it removes the chapters for good.
		const readerId = /^\/tabs\/reader\/([^/]+)/.exec(location.pathname)?.[1];
		const isReadingIt = readerId
			? await getBook(readerId).then(
					(book) => book?.seriesId === target.id,
					() => false,
				)
			: false;
		deleteSeries.mutate(target, {
			onSuccess: () => {
				const page = `/tabs/library/series/${target.id}`;
				if (isReadingIt || location.pathname === page || location.pathname.startsWith(`${page}/`)) {
					navigate({ to: "/tabs/library", search: {}, replace: true });
				}
			},
		});
	};

	return (
		<>
			<ActionSheet
				open={!!serial}
				onOpenChange={(open) => {
					if (!open) onClose();
				}}
				title={serial?.title}
				items={[
					{
						label: "Details",
						icon: BookText,
						onSelect: () => {
							if (serial) navigate({ to: "/tabs/library/series/$id", params: { id: serial.id } });
						},
					},
					{
						label: "Delete series",
						icon: Trash2,
						destructive: true,
						onSelect: () => {
							if (serial) setDeleting(serial);
						},
					},
				]}
			/>
			<ConfirmDialog
				open={!!deleting}
				onOpenChange={(open) => {
					if (!open) setDeleting(null);
				}}
				title="Delete series?"
				description={
					deleting
						? `"${deleting.title}" and all its chapters will be removed from your library.`
						: undefined
				}
				confirmLabel="Delete"
				destructive
				onConfirm={() => void confirmDelete()}
				onCloseAutoFocus={returnFocus}
			/>
		</>
	);
};
