import { Button } from "@lesefluss/ui/button";
import { Progress } from "@lesefluss/ui/progress";
import { createFileRoute } from "@tanstack/react-router";
import { BookA, Plus } from "lucide-react";
import { useRef } from "react";
import { PageHeader } from "@/components/app-shell/page-header";
import { LIST_ROW, LIST_ROW_LABEL, LIST_ROW_SUB } from "@/components/list-row";
import { PageBody } from "@/components/page-body";
import { ReservedCard } from "@/components/reserved-card";
import { SettingsSection } from "@/components/settings/settings-section";
import { toast } from "@/components/toast";
import { queryHooks } from "@/services/db/hooks";
import type { DictionaryRow } from "@/services/db/schema";
import { addDictionary } from "@/services/dictionaries";
import type { DictionaryImportState } from "@/services/dictionaries/import-state";
import { formatBytes } from "@/utils/format-bytes";
import { formatCompactCount } from "@/utils/format-number";
import { languageLabel } from "@/utils/language-label";
import { IS_WEB } from "@/utils/platform";

export const Route = createFileRoute("/tabs/settings/dictionaries")({
	component: DictionariesSettings,
});

/** Android's picker greys out extensions it has no type for, so the app offers every file there. */
const ACCEPT = IS_WEB
	? ".ifo,.idx,.syn,.dict,.dz,.gz,.zip,.tar,.tgz,.bz2,.tbz2,.xz,.7z,.rar"
	: undefined;

function DictionariesSettings() {
	const { data: dictionaries } = queryHooks.useDictionaries();
	const importing = queryHooks.useDictionaryImport();
	const input = useRef<HTMLInputElement>(null);

	const add = async (files: File[]) => {
		const result = await addDictionary(files);
		if (result.ok) toast.success(`Added "${result.name}"`);
		else if (!result.cancelled) toast.error(result.message);
	};

	return (
		<div className="bg-background">
			<PageHeader width="text" title="Dictionaries" icon={BookA} />
			<PageBody width="text">
				<SettingsSection
					title="On this device"
					hint="StarDict dictionaries for looking up words while reading. They stay on this device and are not synced."
				>
					{importing.status === "running" && <ImportRow state={importing} />}
					<ReservedCard isPending={dictionaries === undefined} height="4rem">
						{dictionaries === undefined ? null : dictionaries.length === 0 &&
							importing.status !== "running" ? (
							<p className={`${LIST_ROW} ${LIST_ROW_SUB}`} data-testid="dictionaries-empty">
								No dictionaries yet. Add the .ifo, .idx and .dict files of a StarDict dictionary
								together, or one .zip or .tar.gz that holds them.
							</p>
						) : (
							dictionaries.map((dictionary) => (
								<DictionaryItem key={dictionary.id} dictionary={dictionary} />
							))
						)}
					</ReservedCard>
				</SettingsSection>

				<div className="px-4 pt-4">
					<input
						ref={input}
						type="file"
						multiple
						accept={ACCEPT}
						className="hidden"
						data-testid="dictionary-add-file"
						onChange={(e) => {
							const files = Array.from(e.target.files ?? []);
							e.target.value = "";
							if (files.length > 0) void add(files);
						}}
					/>
					<Button
						onClick={() => input.current?.click()}
						disabled={importing.status === "running"}
						data-testid="dictionary-add"
					>
						<Plus aria-hidden />
						Add dictionary
					</Button>
				</div>
			</PageBody>
		</div>
	);
}

function DictionaryItem({ dictionary }: { dictionary: DictionaryRow }) {
	const language = dictionary.sourceLang
		? languageLabel(dictionary.sourceLang)
		: "Language not set";
	return (
		<div className={LIST_ROW} data-testid="dictionary-row">
			<span className="flex min-w-0 flex-1 flex-col">
				<span className={`${LIST_ROW_LABEL} truncate`}>{dictionary.name}</span>
				<span className={LIST_ROW_SUB}>
					{language} · {formatCompactCount(dictionary.wordCount)} words ·{" "}
					{formatBytes(dictionary.bytes)}
				</span>
			</span>
		</div>
	);
}

const PHASE_LABEL = { copying: "Copying", words: "Adding words" } as const;

function ImportRow({ state }: { state: Extract<DictionaryImportState, { status: "running" }> }) {
	const percent = Math.round((state.progress?.fraction ?? 0) * 100);
	const phase = state.progress ? PHASE_LABEL[state.progress.phase] : "Reading";
	return (
		<div className={LIST_ROW} role="status" data-testid="dictionary-importing">
			<span className="flex min-w-0 flex-1 flex-col gap-2">
				<span className={`${LIST_ROW_LABEL} truncate`}>{state.label}</span>
				<span className={LIST_ROW_SUB}>
					{phase}… {percent}%
				</span>
				<Progress value={percent} aria-label="Dictionary import progress" />
			</span>
			<Button variant="outline" size="sm" onClick={state.cancel} data-testid="dictionary-cancel">
				Cancel
			</Button>
		</div>
	);
}
