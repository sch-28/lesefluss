import { CONNECTOR_LABEL_MAX, type ConnectorKind } from "@lesefluss/core";
import { Button } from "@lesefluss/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@lesefluss/ui/field";
import { Input, InputHitArea } from "@lesefluss/ui/input";
import { SegmentedControl } from "@lesefluss/ui/segmented-control";
import { cn } from "@lesefluss/ui/utils";
import { CircleAlert, CircleCheck, Copy, Loader2, TriangleAlert } from "lucide-react";
import type React from "react";
import { useId, useRef, useState } from "react";
import {
	CONNECTOR_KIND_LABEL,
	type Connection,
	draftProblem,
	isPlainHttp,
	testConnection,
} from "../../services/connectors/connections";
import {
	type ConnectorConfig,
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
import { SheetOrDialog } from "../sheet-or-dialog";
import { toast } from "../toast";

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
};

function emptyDraft(existing?: Connection): Draft {
	return {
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
	};
}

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
};

const KIND_OPTIONS = [
	{ value: "s3", label: CONNECTOR_KIND_LABEL.s3 },
	{ value: "opds", label: CONNECTOR_KIND_LABEL.opds },
] as const;

/** Adds a connection, or with `existing` sets up on this device one another device added. */
export const ConnectionSheet: React.FC<{
	open: boolean;
	existing?: Connection;
	onClose: () => void;
}> = ({ open, existing, onClose }) => (
	<SheetOrDialog
		open={open}
		onOpenChange={(next) => {
			if (!next) onClose();
		}}
		title={existing ? `Set up ${existing.label}` : "Add connection"}
		aside={
			existing ? `${CONNECTOR_KIND_LABEL[existing.kind]} · ${existing.displayHost}` : undefined
		}
	>
		{/* Keyed so a reopened sheet never shows the keys typed last time. */}
		{open && <ConnectionForm key={existing?.id ?? "new"} existing={existing} onDone={onClose} />}
	</SheetOrDialog>
);

const ConnectionForm: React.FC<{ existing?: Connection; onDone: () => void }> = ({
	existing,
	onDone,
}) => {
	const id = useId();
	const [draft, setDraft] = useState<Draft>(() => emptyDraft(existing));
	const [result, setResult] = useState<TestResult | null>(null);
	const [testing, setTesting] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [showAdvanced, setShowAdvanced] = useState(false);
	const [showKeyHelp, setShowKeyHelp] = useState(false);
	const [remember, setRemember] = useState(false);
	const save = queryHooks.useSaveConnection();

	// A test answer belongs to the draft it was run on.
	const draftVersion = useRef(0);
	const set = <K extends keyof Draft>(key: K, value: Draft[K]) => {
		draftVersion.current += 1;
		// The plain-http confirm holds only for the address it was given for.
		const resetsConfirm = key === "endpoint" || key === "catalogUrl" || key === "kind";
		setDraft((d) => ({
			...d,
			[key]: value,
			...(resetsConfirm ? { plainHttpConfirmed: false } : {}),
		}));
		setResult(null);
		setError(null);
	};

	const config = configOf(draft);
	const plainHttp = isPlainHttp(config);
	const endpointError =
		IN_BROWSER && draft.endpoint.trim() ? browserProblem(config)?.detail : undefined;

	const runTest = async () => {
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
		const problem = draftProblem(config);
		if (problem) {
			setError(problem.detail);
			return;
		}
		save.mutate(
			{ config, label: draft.label, existingId: existing?.id, remember },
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
			<div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 pb-4">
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
							id={`${id}-endpoint`}
							label="Endpoint"
							value={draft.endpoint}
							placeholder="https://<account>.r2.cloudflarestorage.com"
							inputMode="url"
							onChange={(v) => set("endpoint", v)}
							error={endpointError}
							description={IN_BROWSER ? WEB_PROVIDERS_IN_WORDS : undefined}
						/>
						<div className="flex gap-3">
							<TextField
								id={`${id}-bucket`}
								label="Bucket"
								value={draft.bucket}
								onChange={(v) => set("bucket", v)}
								className="flex-1"
							/>
							<TextField
								id={`${id}-region`}
								label="Region"
								value={draft.region}
								onChange={(v) => set("region", v)}
								className="w-28"
							/>
						</div>
						<TextField
							id={`${id}-key-id`}
							label="Access key ID"
							value={draft.accessKeyId}
							onChange={(v) => set("accessKeyId", v)}
						/>
						<TextField
							id={`${id}-secret`}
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
							{IN_BROWSER && (
								<TriangleAlert className="mr-1 inline size-3.5 align-[-2px] text-warning" />
							)}
							{IN_BROWSER
								? "Use a read-only key for this bucket only: in a browser, a key is easier to steal than in the app."
								: "Use a read-only key for this bucket only."}{" "}
							<button
								type="button"
								className="font-medium text-foreground underline underline-offset-2"
								aria-expanded={showKeyHelp}
								onClick={() => setShowKeyHelp((v) => !v)}
							>
								How
							</button>
							{showKeyHelp && (
								<ul className="mt-2 flex list-none flex-col gap-1 p-0">
									<li>R2: an API token with Object Read only, for this bucket.</li>
									<li>B2: an application key with Read Only access to this bucket.</li>
									<li>Wasabi: a user whose policy allows only reading and listing this bucket.</li>
									<li>
										AWS: an IAM user allowed only s3:GetObject and s3:ListBucket on this bucket.
									</li>
									{!IN_BROWSER && (
										<li>MinIO: an access key with the readonly policy, limited to this bucket.</li>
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
										remember
											? "Kept until you forget them in Your storage"
											: "Forgotten when this tab closes"
									}
									checked={remember}
									onCheckedChange={setRemember}
								/>
							</div>
						)}
					</>
				) : (
					<>
						<TextField
							id={`${id}-catalog`}
							label="Catalog address"
							value={draft.catalogUrl}
							placeholder="https://komga.example/opds/v1.2/catalog"
							inputMode="url"
							onChange={(v) => set("catalogUrl", v)}
						/>
						<TextField
							id={`${id}-user`}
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
						className="flex flex-col gap-1 rounded-lg border border-warning/40 bg-warning/10"
					>
						<p className="m-0 flex gap-2 px-4 pt-3 text-sm">
							<TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" />
							Plain http is not encrypted: anyone on the network can read your
							{draft.kind === "s3" ? " keys" : " password"} and your books.
						</p>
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
						<button
							type="button"
							className="self-start text-muted-foreground text-sm underline underline-offset-2"
							aria-expanded={showAdvanced}
							onClick={() => setShowAdvanced((v) => !v)}
						>
							Advanced
						</button>
						{showAdvanced && (
							<div className="-mx-4 mt-2 flex flex-col">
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

				{result && <TestOutcome result={result} />}
				{error && <FieldError>{error}</FieldError>}
			</div>

			<div className="flex gap-2 border-border border-t p-4 md:justify-end">
				<Button
					variant="outline"
					className="flex-1 md:flex-none"
					disabled={testing}
					onClick={runTest}
				>
					{testing && <Loader2 className="animate-spin" />}
					Test connection
				</Button>
				<Button className="flex-1 md:flex-none" disabled={save.isPending} onClick={submit}>
					Save
				</Button>
			</div>
		</div>
	);
};

/** The bucket must let this site read it before the browser shows the app any answer. */
const CorsRule: React.FC = () => {
	const rule = corsRuleFor(window.location.origin);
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
				Add this to the bucket&apos;s CORS settings so this site may read it. On B2, the rule&apos;s
				allowed operations are s3_get and s3_head.
			</p>
			<pre className="m-0 max-h-48 overflow-auto rounded-lg bg-muted/50 p-3 text-xs">{rule}</pre>
		</div>
	);
};

const TestOutcome: React.FC<{ result: TestResult }> = ({ result }) => (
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

const TextField: React.FC<{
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
				autoComplete={type === "password" ? "new-password" : "off"}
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
