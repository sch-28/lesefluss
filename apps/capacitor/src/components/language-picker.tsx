import {
	Drawer,
	DrawerContent,
	DrawerDescription,
	DrawerHeader,
	DrawerTitle,
} from "@lesefluss/ui/drawer";
import { Popover, PopoverContent, PopoverTrigger } from "@lesefluss/ui/popover";
import { SearchField } from "@lesefluss/ui/search-field";
import { Check } from "lucide-react";
import type React from "react";
import { useMemo, useState } from "react";
import { useDesktopOverlay } from "../hooks/use-media-query";
import { type LanguageOption, languageOption, searchLanguages } from "../utils/language-label";
import { PickerTrigger } from "./picker-trigger";

const COMMON = ["en", "de", "fr", "es", "it"];

type Props = {
	id?: string;
	value: string | null;
	onChange: (code: string | null) => void;
	/** The language the file declared, offered first. */
	fileLanguage?: string | null;
	/** What no language means here, e.g. "Any language". */
	noneLabel?: string;
	/** No language is a real choice ("Any language"), drawn like a picked value, not a placeholder. */
	isNoneAChoice?: boolean;
	/** What the language is used for. */
	hint?: string;
	"aria-label"?: string;
	className?: string;
};

function baseCode(tag: string | null | undefined): string | null {
	return tag ? (tag.split(/[-_]/)[0]?.toLowerCase() ?? null) : null;
}

/** A sheet on touch, a popover on a wide screen with a mouse, like EntryDialog. */
export const LanguagePicker: React.FC<Props> = ({
	id,
	value,
	onChange,
	fileLanguage,
	noneLabel = "Not set",
	isNoneAChoice = false,
	hint = "Used for hyphenation and RSVP",
	"aria-label": ariaLabel,
	className,
}) => {
	const isDesktop = useDesktopOverlay();
	const [open, setOpen] = useState(false);

	const select = (code: string | null) => {
		onChange(code);
		setOpen(false);
	};

	const trigger = (
		<PickerTrigger
			id={id}
			aria-label={ariaLabel}
			className={className}
			onClick={isDesktop ? undefined : () => setOpen(true)}
			value={value ? languageOption(value).name : isNoneAChoice ? noneLabel : null}
			placeholder={noneLabel}
		/>
	);

	const list = (
		<LanguageList
			value={value}
			fileLanguage={fileLanguage ?? null}
			noneLabel={noneLabel}
			onSelect={select}
		/>
	);

	if (isDesktop) {
		return (
			<Popover open={open} onOpenChange={setOpen}>
				<PopoverTrigger asChild>{trigger}</PopoverTrigger>
				<PopoverContent align="start" className="w-80 p-0">
					<div className="px-3 pt-3">
						<p className="m-0 font-medium text-sm">Language</p>
						<p className="m-0 text-muted-foreground text-xs">{hint}</p>
					</div>
					{list}
				</PopoverContent>
			</Popover>
		);
	}

	return (
		<>
			{trigger}
			<Drawer open={open} onOpenChange={setOpen}>
				<DrawerContent>
					<DrawerHeader>
						<DrawerTitle>Language</DrawerTitle>
						<DrawerDescription>{hint}</DrawerDescription>
					</DrawerHeader>
					{list}
				</DrawerContent>
			</Drawer>
		</>
	);
};

const LanguageList: React.FC<{
	value: string | null;
	fileLanguage: string | null;
	noneLabel: string;
	onSelect: (code: string | null) => void;
}> = ({ value, fileLanguage, noneLabel, onSelect }) => {
	const [query, setQuery] = useState("");
	const [showAll, setShowAll] = useState(false);

	const groups = useMemo(() => {
		if (query.trim()) return [{ label: "Results", options: searchLanguages(query) }];
		const fromFile = baseCode(fileLanguage);
		const browser = baseCode(typeof navigator === "undefined" ? null : navigator.language);
		const common = [...new Set([...(browser ? [browser] : []), ...COMMON])].filter(
			(code) => code !== fromFile,
		);
		const out: { label: string; options: LanguageOption[] }[] = [];
		if (fromFile) out.push({ label: "From the file", options: [languageOption(fromFile)] });
		// A stored tag outside the list ("pt-BR", "x-klingon") stays visible and selectable.
		if (value && value !== fromFile && !common.includes(value)) {
			out.push({ label: "Current", options: [languageOption(value)] });
		}
		out.push({ label: "Common", options: common.map(languageOption) });
		if (showAll) out.push({ label: "All languages", options: searchLanguages("") });
		return out;
	}, [query, fileLanguage, value, showAll]);

	return (
		<div className="flex flex-col gap-2 p-3">
			<SearchField
				aria-label="Search languages"
				placeholder="Search, e.g. Deutsch or de"
				value={query}
				onValueChange={setQuery}
			/>
			<div className="flex max-h-[50vh] flex-col overflow-y-auto">
				{groups.map((group) => (
					<div key={group.label} className="flex flex-col">
						<p className="m-0 px-2 pt-2 pb-1 font-medium text-muted-foreground text-xs">
							{group.label}
						</p>
						{group.options.map((o) => (
							<LanguageRow
								key={`${group.label}-${o.code}`}
								option={o}
								selected={o.code === value}
								onSelect={() => onSelect(o.code)}
							/>
						))}
						{group.options.length === 0 && (
							<p className="m-0 px-2 py-2 text-muted-foreground text-sm">No language found</p>
						)}
					</div>
				))}
				{!query.trim() && !showAll && (
					<button
						type="button"
						onClick={() => setShowAll(true)}
						className="rounded-md px-2 py-2 text-left text-primary text-sm hover:bg-muted"
					>
						All languages…
					</button>
				)}
				{value && (
					<button
						type="button"
						onClick={() => onSelect(null)}
						className="rounded-md px-2 py-2 text-left text-muted-foreground text-sm hover:bg-muted"
					>
						{noneLabel}
					</button>
				)}
			</div>
		</div>
	);
};

const LanguageRow: React.FC<{
	option: LanguageOption;
	selected: boolean;
	onSelect: () => void;
}> = ({ option, selected, onSelect }) => (
	<button
		type="button"
		onClick={onSelect}
		aria-pressed={selected}
		className="flex items-center gap-2 rounded-md px-2 py-2 text-left text-sm hover:bg-muted"
	>
		<span className="flex-1 truncate">
			{option.native !== option.name ? `${option.native} · ${option.name}` : option.name}
		</span>
		<span className="text-muted-foreground text-xs">{option.code}</span>
		{selected && <Check className="size-4 text-primary" />}
	</button>
);
