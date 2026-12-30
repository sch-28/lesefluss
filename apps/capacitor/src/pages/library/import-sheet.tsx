import {
	Drawer,
	DrawerContent,
	DrawerDescription,
	DrawerHeader,
	DrawerTitle,
} from "@lesefluss/ui/drawer";
import {
	ClipboardList,
	FileText,
	FolderOpen,
	HardDrive,
	Link as LinkIcon,
	ListOrdered,
	type LucideIcon,
} from "lucide-react";
import type React from "react";
import { ActionSheet } from "../../components/action-sheet";
import { FINE_POINTER_QUERY, useMediaQuery } from "../../hooks/use-media-query";
import { batchPickerKind } from "../../services/book-import";
import { IMPORT_FORMATS_LINE } from "../../services/book-import/formats";
import { BATCH_IMPORT_COPY } from "./batch-import/copy";

interface ImportSheetProps {
	isOpen: boolean;
	onClose: () => void;
	onPickFile: () => void;
	onPickFolder: () => void;
	onPickClipboard: () => void;
	onPickUrl: () => void;
	onPickReadingList: () => void;
	/** Always offered: with storage off or not set up, its page leads to the setup. */
	onPickStorage: () => void;
}

type Source = {
	key: "file" | "folder" | "clipboard" | "url" | "readingList" | "storage";
	icon: LucideIcon;
	title: string;
	subtitle: string;
};

const SOURCES: Source[] = [
	{
		key: "file",
		icon: FileText,
		title: "Import file",
		subtitle: IMPORT_FORMATS_LINE,
	},
	{
		key: "folder",
		icon: FolderOpen,
		title: BATCH_IMPORT_COPY[batchPickerKind()].menuTitle,
		subtitle: BATCH_IMPORT_COPY[batchPickerKind()].menuSubtitle,
	},
	{
		key: "clipboard",
		icon: ClipboardList,
		title: "Paste text",
		subtitle: "From clipboard",
	},
	{
		key: "url",
		icon: LinkIcon,
		title: "Import from URL",
		subtitle: "Articles and web novels",
	},
	{
		key: "readingList",
		icon: ListOrdered,
		title: "Import reading order",
		subtitle: "Ordered collection from a list, link or .cbl",
	},
];

const STORAGE_SOURCE: Source = {
	key: "storage",
	icon: HardDrive,
	title: "From your storage",
	subtitle: "A file, or a folder as a collection",
};

const ImportSheet: React.FC<ImportSheetProps> = ({
	isOpen,
	onClose,
	onPickFile,
	onPickFolder,
	onPickClipboard,
	onPickUrl,
	onPickReadingList,
	onPickStorage,
}) => {
	const handlers: Record<Source["key"], () => void> = {
		file: onPickFile,
		folder: onPickFolder,
		clipboard: onPickClipboard,
		url: onPickUrl,
		readingList: onPickReadingList,
		storage: onPickStorage,
	};
	const sources = [...SOURCES, STORAGE_SOURCE];

	const handlePick = (key: Source["key"]) => {
		onClose();
		handlers[key]();
	};
	const isFinePointer = useMediaQuery(FINE_POINTER_QUERY);

	if (isFinePointer) {
		return (
			<ActionSheet
				open={isOpen}
				onOpenChange={(open) => {
					if (!open) onClose();
				}}
				title="Add a book"
				items={sources.map((s) => ({
					label: s.title,
					hint: s.subtitle,
					icon: s.icon,
					onSelect: handlers[s.key],
				}))}
			/>
		);
	}

	return (
		<Drawer
			open={isOpen}
			onOpenChange={(open) => {
				if (!open) onClose();
			}}
		>
			<DrawerContent>
				<DrawerHeader>
					<DrawerTitle>Add a book</DrawerTitle>
					<DrawerDescription className="sr-only">Pick where the book comes from.</DrawerDescription>
				</DrawerHeader>
				<div className="flex min-h-0 flex-col overflow-y-auto px-2 pb-[calc(var(--safe-bottom)+0.5rem)]">
					{sources.map((s) => {
						const Icon = s.icon;
						return (
							<button
								key={s.key}
								type="button"
								onClick={() => handlePick(s.key)}
								className="flex items-center gap-4 rounded-md px-3 py-3 text-left transition-colors hover:bg-muted"
							>
								<Icon className="size-5 shrink-0 text-muted-foreground" />
								<div className="flex flex-col">
									<span className="font-medium text-base text-foreground">{s.title}</span>
									<span className="text-muted-foreground text-sm">{s.subtitle}</span>
								</div>
							</button>
						);
					})}
				</div>
			</DrawerContent>
		</Drawer>
	);
};

export default ImportSheet;
