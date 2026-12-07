import { CREDENTIAL_MAX } from "@lesefluss/core/connectors";
import type { PairCredentials, PairSendItem } from "@lesefluss/core/pairing";
import { Button } from "@lesefluss/ui/button";
import { Label } from "@lesefluss/ui/label";
import { RadioGroup, RadioGroupItem } from "@lesefluss/ui/radio-group";
import { cn } from "@lesefluss/ui/utils";
import { Loader2 } from "lucide-react";
import { useId, useState } from "react";
import { ToggleRow } from "@/components/app-shell/toggle-row";
import { LIST_CARD, WARNING_SURFACE } from "@/components/card";
import { LIST_ROW, LIST_ROW_LABEL, LIST_ROW_SUB } from "@/components/list-row";
import { CONNECTOR_KIND_LABEL, type Connection } from "@/services/connectors/connections";
import { KEY_TEST_LIMIT, KEY_TEST_LIMITED } from "@/services/connectors/connector-http";
import type { TestResult } from "@/services/connectors/types";
import { sharedByText } from "./connection-row";
import { TestOutcome, TextField } from "./connection-sheet";
import { WarningLine } from "./warning-line";

/** One button row for every pairing step, its main action last. */
export const PAIR_ACTIONS = "flex flex-col-reverse gap-2 md:flex-row md:justify-end";

export const OWN_KEY_FIELD_ERROR = "That is your own key; choose Share your key or enter another";

type KeyChoice = "own" | "other";
type TypedKey = { first: string; second: string };

/** What the sender chose before the code; kept so a refused key can be typed again. */
export type ShareDraft = {
	chosen: string[];
	key: KeyChoice;
	typed: Record<string, TypedKey>;
};

export type SharePlan = { items: PairSendItem[]; credentials?: Record<string, PairCredentials> };

/** Her own connections that are set up here; a received one is the sharer's to share. */
export const shareable = (connections: Connection[]) =>
	connections.filter((c) => c.connectedHere && !c.sharedBy);

export function sharePlan(draft: ShareDraft, connections: Connection[]): SharePlan {
	const picked = shareable(connections).filter((c) => draft.chosen.includes(c.id));
	const items = picked.map((c) => ({ id: c.id, label: c.label }));
	if (draft.key === "own") return { items };
	const credentials: Record<string, PairCredentials> = {};
	for (const c of picked) {
		const typed = draft.typed[c.id] ?? { first: "", second: "" };
		credentials[c.id] =
			c.kind === "s3"
				? { accessKeyId: typed.first.trim(), secretAccessKey: typed.second }
				: { username: typed.first.trim(), password: typed.second };
	}
	return { items, credentials };
}

const FIELDS = {
	s3: {
		first: {
			label: "Access key ID",
			missing: "Enter the access key ID",
			max: CREDENTIAL_MAX.accessKeyId,
		},
		second: { label: "Secret access key", max: CREDENTIAL_MAX.secretAccessKey },
	},
	opds: {
		first: { label: "User name", missing: "Enter the user name", max: CREDENTIAL_MAX.username },
		second: { label: "Password", max: CREDENTIAL_MAX.password },
	},
} as const;

type FieldErrors = Record<string, Partial<Record<keyof TypedKey, string>>>;

function missing(draft: ShareDraft, picked: Connection[]): FieldErrors {
	const errors: FieldErrors = {};
	if (draft.key === "own") return errors;
	for (const c of picked) {
		const typed = draft.typed[c.id] ?? { first: "", second: "" };
		const at: Partial<Record<keyof TypedKey, string>> = {};
		if (!typed.first.trim()) at.first = FIELDS[c.kind].first.missing;
		if (c.kind === "s3" && !typed.second) at.second = "Enter the secret access key";
		if (at.first || at.second) errors[c.id] = at;
	}
	return errors;
}

/**
 * Which connections go to a friend and with which key, chosen before the code
 * is shown. `ownKeyAt`: the connections whose typed key was refused as the sender's own.
 */
export function ShareSetup({
	connections,
	initial,
	ownKeyAt,
	submitLabel,
	busy = false,
	testWith,
	checkOwnKey,
	onSubmit,
}: {
	connections: Connection[];
	initial: ShareDraft;
	ownKeyAt?: readonly string[];
	submitLabel: string;
	busy?: boolean;
	/** Absent where the engine cannot test a typed key; the Test button is then hidden. */
	testWith?: (id: string, credentials: PairCredentials) => Promise<TestResult>;
	/** Absent on an older desktop preload; the engine then refuses an own key only at sending. */
	checkOwnKey?: (id: string, credentials: PairCredentials) => Promise<boolean>;
	onSubmit: (draft: ShareDraft) => void;
}) {
	const id = useId();
	const [draft, setDraft] = useState(initial);
	const [errors, setErrors] = useState<FieldErrors>(() =>
		Object.fromEntries((ownKeyAt ?? []).map((at) => [at, { first: OWN_KEY_FIELD_ERROR }])),
	);
	const [tests, setTests] = useState<Record<string, TestResult | "testing">>({});
	const [checking, setChecking] = useState(false);
	const own = shareable(connections);
	const received = connections.filter((c) => c.sharedBy);
	const picked = own.filter((c) => draft.chosen.includes(c.id));

	const setTyped = (connectionId: string, field: keyof TypedKey, value: string) => {
		setDraft((d) => {
			const typed = d.typed[connectionId] ?? { first: "", second: "" };
			return { ...d, typed: { ...d.typed, [connectionId]: { ...typed, [field]: value } } };
		});
		setErrors((e) => ({ ...e, [connectionId]: {} }));
		setTests((t) => {
			const { [connectionId]: _, ...rest } = t;
			return rest;
		});
	};

	/** The picked connections whose typed key is the stored one; a refused check leaves it to the engine's own. */
	const ownKeysOf = async (ids: readonly string[]): Promise<string[]> => {
		if (!checkOwnKey) return [];
		const typed = sharePlan({ ...draft, chosen: [...ids] }, connections).credentials ?? {};
		const own = await Promise.all(
			Object.entries(typed).map(([at, credentials]) =>
				checkOwnKey(at, credentials).then(
					(is) => (is ? at : null),
					() => null,
				),
			),
		);
		return own.filter((at): at is string => at !== null);
	};
	const markOwnKeys = (ids: readonly string[]) =>
		setErrors((e) => ({
			...e,
			...Object.fromEntries(ids.map((at) => [at, { first: OWN_KEY_FIELD_ERROR }])),
		}));

	const test = async (c: Connection) => {
		if (!testWith) return;
		const credentials = sharePlan({ ...draft, chosen: [c.id] }, connections).credentials?.[c.id];
		if (!credentials) return;
		setTests((t) => ({ ...t, [c.id]: "testing" }));
		if ((await ownKeysOf([c.id])).length > 0) {
			markOwnKeys([c.id]);
			setTests(({ [c.id]: _, ...rest }) => rest);
			return;
		}
		const result = await testWith(c.id, credentials).catch(
			(err: unknown): TestResult =>
				err instanceof Error && err.message.includes(KEY_TEST_LIMIT)
					? KEY_TEST_LIMITED
					: { ok: false, part: "response", detail: "Could not test the key" },
		);
		setTests((t) => ({ ...t, [c.id]: result }));
	};

	const submit = async () => {
		const found = missing(draft, picked);
		setErrors(found);
		if (Object.keys(found).length > 0) return;
		if (draft.key === "other") {
			setChecking(true);
			const own = await ownKeysOf(picked.map((c) => c.id)).finally(() => setChecking(false));
			if (own.length > 0) return markOwnKeys(own);
		}
		onSubmit(draft);
	};

	return (
		<form
			className="flex flex-col gap-4"
			onSubmit={(e) => {
				e.preventDefault();
				void submit();
			}}
		>
			<div className="flex flex-col gap-2">
				<p className="m-0 font-medium text-sm">What to share</p>
				<div className={LIST_CARD}>
					{own.map((c) => (
						<ToggleRow
							key={c.id}
							title={c.label}
							subtitle={`${CONNECTOR_KIND_LABEL[c.kind]} · ${c.displayHost}`}
							checked={draft.chosen.includes(c.id)}
							onCheckedChange={(on) =>
								setDraft((d) => ({
									...d,
									chosen: on ? [...d.chosen, c.id] : d.chosen.filter((x) => x !== c.id),
								}))
							}
						/>
					))}
					{received.map((c) => (
						<div key={c.id} className={cn(LIST_ROW, "flex-col items-start gap-0 opacity-70")}>
							<span className={LIST_ROW_LABEL}>{c.label}</span>
							<span className={LIST_ROW_SUB}>{sharedByText(c)} · only they can share it</span>
						</div>
					))}
				</div>
			</div>

			<RadioGroup
				aria-label="Which key"
				value={draft.key}
				onValueChange={(key) => setDraft((d) => ({ ...d, key: key as KeyChoice }))}
				className="gap-0"
			>
				<KeyOption
					id={`${id}-own`}
					value="own"
					title="Share your key"
					subtitle="They get the same key you use"
				/>
				<KeyOption
					id={`${id}-other`}
					value="other"
					title="Use a different key"
					subtitle="One you made for them at your provider, e.g. read-only"
				/>
			</RadioGroup>

			{draft.key === "other" &&
				picked.map((c) => {
					const typed = draft.typed[c.id] ?? { first: "", second: "" };
					const result = tests[c.id];
					const keyWrong =
						result && result !== "testing" && !result.ok && result.part === "credentials"
							? result.detail
							: undefined;
					return (
						<fieldset
							key={c.id}
							disabled={checking}
							className="m-0 flex flex-col gap-3 border-0 p-0"
						>
							<legend className="mb-2 p-0 font-medium text-sm">Key for {c.label}</legend>
							<TextField
								id={`${id}-${c.id}-first`}
								label={FIELDS[c.kind].first.label}
								value={typed.first}
								maxLength={FIELDS[c.kind].first.max}
								error={errors[c.id]?.first ?? keyWrong}
								onChange={(v) => setTyped(c.id, "first", v)}
							/>
							<TextField
								id={`${id}-${c.id}-second`}
								label={FIELDS[c.kind].second.label}
								type="password"
								value={typed.second}
								maxLength={FIELDS[c.kind].second.max}
								error={errors[c.id]?.second}
								onChange={(v) => setTyped(c.id, "second", v)}
							/>
							{testWith && (
								<div className="flex min-h-11 items-center gap-3">
									<Button
										type="button"
										variant="outline"
										disabled={result === "testing" || !typed.first.trim()}
										onClick={() => void test(c)}
									>
										{result === "testing" && <Loader2 className="animate-spin" />}
										Test
									</Button>
									{result && result !== "testing" && !keyWrong && <TestOutcome result={result} />}
								</div>
							)}
						</fieldset>
					);
				})}

			<div role="note" className={cn(WARNING_SURFACE, "px-3 py-2")}>
				<WarningLine>
					{draft.key === "own"
						? "They can do everything this key allows: read, add and delete files, and at many providers every bucket of the account. To take access back, delete the key at your provider. That also signs out your own devices; a different key avoids that."
						: "Make it read-only at your provider. To take access back, delete this key there; your own key stays untouched."}
				</WarningLine>
			</div>

			<div className={PAIR_ACTIONS}>
				<Button type="submit" disabled={busy || checking || picked.length === 0}>
					{(busy || checking) && <Loader2 className="animate-spin" />}
					{submitLabel}
				</Button>
			</div>
		</form>
	);
}

function KeyOption({
	id,
	value,
	title,
	subtitle,
}: {
	id: string;
	value: KeyChoice;
	title: string;
	subtitle: string;
}) {
	return (
		<Label
			htmlFor={id}
			className="flex min-h-12 cursor-pointer items-center gap-3 rounded-md px-1 py-2 font-normal has-[[data-state=checked]]:bg-muted"
		>
			<RadioGroupItem id={id} value={value} />
			<span className="min-w-0 flex-1">
				<span className="block text-foreground text-sm">{title}</span>
				<span className="block text-muted-foreground text-xs">{subtitle}</span>
			</span>
		</Label>
	);
}
