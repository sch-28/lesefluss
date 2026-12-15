import { CONNECTOR_LABEL_MAX, type ConnectorKind } from "@lesefluss/core";
import { AnimatedHeight } from "@lesefluss/ui/animated-height";
import { BusyLabel } from "@lesefluss/ui/busy-label";
import { Button } from "@lesefluss/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@lesefluss/ui/field";
import { Input, InputHitArea } from "@lesefluss/ui/input";
import { SegmentedControl } from "@lesefluss/ui/segmented-control";
import { cn } from "@lesefluss/ui/utils";
import { ChevronDown, CircleAlert, CircleCheck, Copy, TriangleAlert } from "lucide-react";
import type React from "react";
import { useEffect, useId, useRef, useState } from "react";
import {
	CONNECTOR_KIND_LABEL,
	type Connection,
	draftProblem,
	isPlainHttp,
	testConnection,
} from "../../services/connectors/connections";
import { loadConnectorConfig } from "../../services/connectors/secrets";
import {
	type ConnectorConfig,
	type DraftField,
	S3_REGION_DEFAULT,
	type TestFailurePart,
	type TestResult,
} from "../../services/connectors/types";
import {
	browserProblem,
	corsRuleFor,
	IN_BROWSER,
	WEB_PROVIDERS_IN_WORDS,
} from "../../services/connectors/web-connections";
import { queryHooks } from "../../services/db/hooks";
import { ToggleRow } from "../app-shell/toggle-row";
import { WARNING_SURFACE } from "../card";
import { ReservedCard } from "../reserved-card";
import { SheetOrDialog } from "../sheet-or-dialog";
import { toast } from "../toast";
import { WarningLine } from "./warning-line";

type Draft = {
	kind: ConnectorKind;
	endpoint: string;
	region: string;
	bucket: string;
	prefix: string;
	pathStyle: boolean;
	accessKeyId: string;
	secretAccessKey: string;
	catalogUrl: string;
	username: string;
	password: string;
	plainHttpConfirmed: boolean;
	label: string;
	remember: boolean;
};

/** A new draft, or one filled from the setup this device holds so it can be edited. */
function draftOf(existing?: Connection, held?: ConnectorConfig | null): Draft {
	const base: Draft = {
		kind: existing?.kind ?? "s3",
		endpoint: "",
		region: S3_REGION_DEFAULT,
		bucket: "",
		prefix: "",
		pathStyle: false,
		accessKeyId: "",
		secretAccessKey: "",
		catalogUrl: "",
		username: "",
		password: "",
		plainHttpConfirmed: false,
		label: existing?.label ?? "",
		remember: existing?.keysRemembered ?? false,
	};
	if (held?.kind === "s3") {
		const { kind: _, ...fields } = held;
		return { ...base, ...fields };
	}
	if (held?.kind === "opds") {
		const { kind: _, ...fields } = held;
		return { ...base, ...fields };
	}
	return base;
}

/**
 * Held by the sheet, not the form, so switching between dialog and bottom sheet
 * (a resize) keeps what was typed; dropped on close so a reopened sheet never shows old keys.
 */
function useDraft(open: boolean, existing?: Connection) {
	const [draft, setDraft] = useState<Draft | null>(null);
	const id = existing?.id;
	const isEdit = Boolean(existing?.connectedHere);
	// biome-ignore lint/correctness/useExhaustiveDependencies: a refetched row with the same id must not reset what is typed
	useEffect(() => {
		if (!open) {
			setDraft(null);
			return;
		}
		if (!isEdit || !id) {
			setDraft(draftOf(existing));
			return;
		}
		let live = true;
		loadConnectorConfig(id).then(
			(held) => live && setDraft(draftOf(existing, held)),
			() => live && setDraft(draftOf(existing)),
		);
		return () => {
			live = false;
		};
	}, [open, id, isEdit]);
	// A new connection needs nothing loaded, so its form shows from the first frame.
	return [draft ?? (open && !isEdit ? draftOf(existing) : null), setDraft] as const;
}

const FIELD_INPUT: Record<DraftField, string> = {
	endpoint: "endpoint",
	bucket: "bucket",
	region: "region",
	accessKeyId: "key-id",
	secretAccessKey: "secret",
	catalogUrl: "catalog",
	username: "user",
};

const scrollIntoView = (el: HTMLElement | null) =>
	el?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });

function configOf(d: Draft): ConnectorConfig {
	if (d.kind === "s3") {
		return {
			kind: "s3",
			endpoint: d.endpoint.trim(),
			region: d.region.trim() || S3_REGION_DEFAULT,
			bucket: d.bucket.trim(),
			prefix: d.prefix.trim(),
			pathStyle: d.pathStyle,
			accessKeyId: d.accessKeyId.trim(),
			secretAccessKey: d.secretAccessKey.trim(),
			plainHttpConfirmed: d.plainHttpConfirmed,
		};
	}
	return {
		kind: "opds",
		catalogUrl: d.catalogUrl.trim(),
		username: d.username.trim(),
		password: d.password,
		plainHttpConfirmed: d.plainHttpConfirmed,
	};
}

const PART_LABEL: Record<TestFailurePart, string> = {
	address: "Address",
	credentials: "Sign-in",
	permission: "Permission",
	bucket: "Bucket",
	cors: "Browser access",
	response: "Answer",
	limit: "Test",
};

const KIND_OPTIONS = [
	{ value: "s3", label: CONNECTOR_KIND_LABEL.s3 },
	{ value: "opds", label: CONNECTOR_KIND_LABEL.opds },
] as const;

/**
 * Adds a connection; with `existing` sets up on this device one another device
 * added, or edits the one set up here.
 */
export const ConnectionSheet: React.FC<{
	open: boolean;
	existing?: Connection;
	onClose: () => void;
}> = ({ open, existing, onClose }) => {
	const [draft, setDraft] = useDraft(open, existing);
	const title = !existing
		? "Add connection"
		: existing.connectedHere
			? `Edit ${existing.label}`
			: `Set up ${existing.label}`;
	return (
		<SheetOrDialog
			open={open}
			onOpenChange={(next) => {
				if (!next) onClose();
			}}
			title={title}
			aside={
				existing ? `${CONNECTOR_KIND_LABEL[existing.kind]} · ${existing.displayHost}` : undefined
			}
		>
			{open &&
				(draft ? (
					<ConnectionForm
						existing={existing}
						draft={draft}
						onDraftChange={(change) => setDraft((d) => (d ? change(d) : d))}
						onDone={onClose}
					/>
				) : (
					<ReservedCard isPending height="12rem" />
				))}
		</SheetOrDialog>
	);
};

const ConnectionForm: React.FC<{
	existing?: Connection;
	draft: Draft;
	onDraftChange: (change: (d: Draft) => Draft) => void;
	onDone: () => void;
}> = ({ existing, draft, onDraftChange, onDone }) => {
	const id = useId();
	const [result, setResult] = useState<TestResult | null>(null);
	const [testing, setTesting] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [fieldError, setFieldError] = useState<{ field: DraftField; detail: string } | null>(null);
	const [showAdvanced, setShowAdvanced] = useState(draft.pathStyle || draft.prefix !== "");
	const [showKeyHelp, setShowKeyHelp] = useState(false);
	const save = queryHooks.useSaveConnection();
	const outcomeRef = useRef<HTMLDivElement>(null);
	const keyHelpRef = useRef<HTMLUListElement>(null);
	const advancedRef = useRef<HTMLDivElement>(null);

	useEffect(() => {
		if (result || error) scrollIntoView(outcomeRef.current);
	}, [result, error]);
	useEffect(() => {
		if (showKeyHelp) scrollIntoView(keyHelpRef.current);
	}, [showKeyHelp]);
	useEffect(() => {
		if (showAdvanced) scrollIntoView(advancedRef.current);
	}, [showAdvanced]);

	// A test answer belongs to the draft it was run on.
	const draftVersion = useRef(0);
	const set = <K extends keyof Draft>(key: K, value: Draft[K]) => {
		draftVersion.current += 1;
		// The plain-http confirm holds only for the address it was given for.
		const resetsConfirm = key === "endpoint" || key === "catalogUrl" || key === "kind";
		onDraftChange((d) => ({
			...d,
			[key]: value,
			...(resetsConfirm ? { plainHttpConfirmed: false } : {}),
		}));
		setResult(null);
		setError(null);
		setFieldError(null);
	};
	const errorAt = (field: DraftField) =>
		fieldError?.field === field ? fieldError.detail : undefined;
	const inputId = (field: DraftField) => `${id}-${FIELD_INPUT[field]}`;

	/** Shows a problem with one input at that input; true when there was one. */
	const flagField = (): boolean => {
		const problem = draftProblem(config);
		if (!problem?.field) return false;
		setFieldError({ field: problem.field, detail: problem.detail });
		document.getElementById(inputId(problem.field))?.focus();
		return true;
	};

	const config = configOf(draft);
	const plainHttp = isPlainHttp(config);
	const endpointError =
		IN_BROWSER && draft.endpoint.trim() ? browserProblem(config)?.detail : undefined;

	const runTest = async () => {
		if (flagField()) return;
		setTesting(true);
		setError(null);
		const version = draftVersion.current;
		try {
			const answer = await testConnection(config);
			if (version === draftVersion.current) setResult(answer);
		} finally {
			setTesting(false);
		}
	};

	const submit = () => {
		if (flagField()) return;
		const problem = draftProblem(config);
		if (problem) {
			setError(problem.detail);
			return;
		}
		save.mutate(
			{ config, label: draft.label, existingId: existing?.id, remember: draft.remember },
			{
				onSuccess: (row) => {
					toast.success(`${row.label} saved`);
					onDone();
				},
				onError: (err) => setError(err instanceof Error ? err.message : "Could not save"),
			},
		);
	};

	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 pb-4">
				<AnimatedHeight className="flex flex-col gap-4">
					{!IN_BROWSER && (
						<SegmentedControl
							aria-label="Connection type"
							value={draft.kind}
							onValueChange={(kind) => set("kind", kind)}
							options={KIND_OPTIONS}
							disabled={Boolean(existing)}
						/>
					)}

					{draft.kind === "s3" ? (
						<>
							<TextField
								id={inputId("endpoint")}
								label="Endpoint"
								value={draft.endpoint}
								placeholder="https://<account>.r2.cloudflarestorage.com"
								inputMode="url"
								onChange={(v) => set("endpoint", v)}
								error={errorAt("endpoint") ?? endpointError}
								description={IN_BROWSER ? WEB_PROVIDERS_IN_WORDS : undefined}
							/>
							<div className="flex gap-3">
								<TextField
									id={inputId("bucket")}
									error={errorAt("bucket")}
									label="Bucket"
									value={draft.bucket}
									onChange={(v) => set("bucket", v)}
									className="flex-1"
								/>
								<TextField
									id={inputId("region")}
									error={errorAt("region")}
									label="Region"
									value={draft.region}
									onChange={(v) => set("region", v)}
									className="w-28"
								/>
							</div>
							<TextField
								id={inputId("accessKeyId")}
								error={errorAt("accessKeyId")}
								label="Access key ID"
								value={draft.accessKeyId}
								onChange={(v) => set("accessKeyId", v)}
							/>
							<TextField
								id={inputId("secretAccessKey")}
								error={errorAt("secretAccessKey")}
								label="Secret access key"
								type="password"
								value={draft.secretAccessKey}
								onChange={(v) => set("secretAccessKey", v)}
							/>
							<div
								className={cn(
									"rounded-lg px-3 py-2 text-xs",
									IN_BROWSER
										? "border border-warning/40 bg-warning/10 text-foreground"
										: "bg-muted/50 text-muted-foreground",
								)}
							>
								<div className="flex items-center gap-2">
									<p className="m-0 flex-1">
										{IN_BROWSER && (
											<TriangleAlert className="mr-1 inline size-3.5 align-[-2px] text-warning" />
										)}
										{IN_BROWSER
											? "Use a key for this bucket only: in a browser, a key is easier to steal than in the app. A read-only key is safest, but books can't be stored or moved there."
											: "Use a key for this bucket only. A read-only key is safest, but books can't be stored or moved there."}
									</p>
									<Button
										variant="link"
										size="sm"
										className="shrink-0 text-foreground"
										aria-expanded={showKeyHelp}
										onClick={() => setShowKeyHelp((v) => !v)}
									>
										{showKeyHelp ? "Hide" : "How"}
									</Button>
								</div>
								{showKeyHelp && (
									<ul ref={keyHelpRef} className="mt-2 flex list-none flex-col gap-1 p-0">
										<li>
											R2: an API token for this bucket with Object Read only, or Object Read &amp;
											Write to store books there.
										</li>
										<li>
											B2: an application key for this bucket with Read Only, or Read and Write to
											store books there.
										</li>
										<li>
											Wasabi: a user whose policy allows reading and listing this bucket, plus
											writing and deleting to store books there.
										</li>
										<li>
											AWS: an IAM user allowed s3:GetObject and s3:ListBucket on this bucket, plus
											s3:PutObject and s3:DeleteObject to store books there.
										</li>
										{!IN_BROWSER && (
											<li>
												MinIO: an access key limited to this bucket with the readonly policy, or
												readwrite to store books there.
											</li>
										)}
									</ul>
								)}
							</div>
							{IN_BROWSER && <CorsRule />}
							{IN_BROWSER && (
								<div className="-mx-4">
									<ToggleRow
										id={`${id}-remember`}
										title="Remember keys on this browser"
										subtitle={
											draft.remember
												? "Kept until you forget them in Your storage"
												: "Forgotten when this tab closes"
										}
										checked={draft.remember}
										onCheckedChange={(remember) => onDraftChange((d) => ({ ...d, remember }))}
									/>
								</div>
							)}
						</>
					) : (
						<>
							<TextField
								id={inputId("catalogUrl")}
								error={errorAt("catalogUrl")}
								label="Catalog address"
								value={draft.catalogUrl}
								placeholder="https://komga.example/opds/v1.2/catalog"
								inputMode="url"
								onChange={(v) => set("catalogUrl", v)}
							/>
							<TextField
								id={inputId("username")}
								error={errorAt("username")}
								label="User name"
								value={draft.username}
								onChange={(v) => set("username", v)}
							/>
							<TextField
								id={`${id}-password`}
								label="Password"
								type="password"
								value={draft.password}
								onChange={(v) => set("password", v)}
							/>
						</>
					)}

					{plainHttp && (
						<div
							role="alert"
							className={cn(WARNING_SURFACE, "flex flex-col gap-1 overflow-hidden")}
						>
							<WarningLine className="px-4 pt-3">
								Plain http is not encrypted: anyone on the network can read your
								{draft.kind === "s3" ? " keys" : " password"} and your books.
							</WarningLine>
							<ToggleRow
								id={`${id}-cleartext`}
								title="Send over plain http"
								subtitle="Only on a network you trust"
								checked={draft.plainHttpConfirmed}
								onCheckedChange={(v) => set("plainHttpConfirmed", v)}
							/>
						</div>
					)}

					<TextField
						id={`${id}-label`}
						label="Label"
						value={draft.label}
						maxLength={CONNECTOR_LABEL_MAX}
						placeholder="Defaults to the host"
						onChange={(v) => set("label", v)}
						description="Shows on your other devices. Keys and the address stay here."
					/>

					{draft.kind === "s3" && (
						<div className="flex flex-col">
							<Button
								variant="ghost"
								size="sm"
								className="self-start text-muted-foreground"
								aria-expanded={showAdvanced}
								onClick={() => setShowAdvanced((v) => !v)}
							>
								Advanced
								<ChevronDown className={cn("transition-transform", showAdvanced && "rotate-180")} />
							</Button>
							{showAdvanced && (
								<div ref={advancedRef} className="-mx-4 mt-2 flex flex-col">
									<ToggleRow
										id={`${id}-path-style`}
										title="Path-style addresses"
										subtitle="For MinIO and servers without bucket subdomains"
										checked={draft.pathStyle}
										onCheckedChange={(v) => set("pathStyle", v)}
									/>
									<div className="px-4 pt-2">
										<TextField
											id={`${id}-prefix`}
											label="Folder"
											value={draft.prefix}
											placeholder="books/"
											onChange={(v) => set("prefix", v)}
										/>
									</div>
								</div>
							)}
						</div>
					)}

					<div ref={outcomeRef} className="flex flex-col gap-2 empty:hidden">
						{result && <TestOutcome result={result} />}
						{error && <FieldError>{error}</FieldError>}
					</div>
				</AnimatedHeight>
			</div>

			<div className="flex gap-2 border-border border-t p-4 md:justify-end">
				<Button
					variant="outline"
					className="flex-1 md:flex-none"
					disabled={testing}
					onClick={runTest}
				>
					<BusyLabel isBusy={testing} label="Test connection" busyLabel="Testing…" />
				</Button>
				<Button className="flex-1 md:flex-none" disabled={save.isPending} onClick={submit}>
					Save
				</Button>
			</div>
		</div>
	);
};

/** The bucket must let this site read it (and, to store books, write it) before the browser shows the app any answer. */
export const CorsRule: React.FC<{ write?: boolean }> = ({ write = false }) => {
	const rule = corsRuleFor(window.location.origin, { write });
	const copy = () =>
		navigator.clipboard.writeText(rule).then(
			() => toast.success("CORS rule copied"),
			() => toast.error("Could not copy; select the rule instead"),
		);
	return (
		<div className="flex flex-col gap-2">
			<div className="flex items-center justify-between gap-2">
				<span className="font-medium text-sm">Bucket CORS rule</span>
				<Button variant="ghost" size="sm" onClick={copy}>
					<Copy /> Copy
				</Button>
			</div>
			<p className="m-0 text-muted-foreground text-xs">
				{write
					? "Put this in place of the bucket's CORS rule so this site may read it and store books in it. On B2, the rule's allowed operations are s3_get, s3_head, s3_put, s3_post and s3_delete."
					: "Add this to the bucket's CORS settings so this site may read it. On B2, the rule's allowed operations are s3_get and s3_head."}
			</p>
			<pre className="m-0 max-h-48 overflow-auto rounded-lg bg-muted/50 p-3 text-xs">{rule}</pre>
		</div>
	);
};

export const TestOutcome: React.FC<{ result: TestResult }> = ({ result }) => (
	<p
		role="status"
		className={cn("m-0 flex gap-2 text-sm", result.ok ? "text-foreground" : "text-destructive")}
	>
		{result.ok ? (
			<CircleCheck className="mt-0.5 size-4 shrink-0 text-success" />
		) : (
			<CircleAlert className="mt-0.5 size-4 shrink-0" />
		)}
		<span>{result.ok ? result.detail : `${PART_LABEL[result.part]}: ${result.detail}`}</span>
	</p>
);

export const TextField: React.FC<{
	id: string;
	label: string;
	value: string;
	onChange: (value: string) => void;
	type?: "text" | "password";
	placeholder?: string;
	inputMode?: "url" | "text";
	maxLength?: number;
	description?: string;
	error?: string;
	className?: string;
}> = ({ id, label, value, onChange, type = "text", description, error, className, ...rest }) => (
	<Field className={className}>
		<FieldLabel htmlFor={id}>{label}</FieldLabel>
		<InputHitArea>
			<Input
				id={id}
				type={type}
				value={value}
				autoCapitalize="off"
				autoCorrect="off"
				// "new-password" made Chrome paint the field as a grey autofill block and offer to save the key.
				autoComplete="off"
				data-1p-ignore
				data-lpignore="true"
				spellCheck={false}
				onChange={(e) => onChange(e.target.value)}
				aria-invalid={error ? true : undefined}
				{...rest}
			/>
		</InputHitArea>
		{error ? (
			<FieldError>{error}</FieldError>
		) : (
			description && <FieldDescription>{description}</FieldDescription>
		)}
	</Field>
);
