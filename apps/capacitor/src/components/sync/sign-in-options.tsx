import { BusyLabel } from "@lesefluss/ui/busy-label";
import { Button, buttonVariants } from "@lesefluss/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@lesefluss/ui/field";
import { Input, InputHitArea } from "@lesefluss/ui/input";
import { cn } from "@lesefluss/ui/utils";
import {
	ArrowRight,
	ChevronDown,
	ChevronRight,
	ClipboardPaste,
	Globe,
	type LucideIcon,
	Mail,
	Smartphone,
} from "lucide-react";
import { Accordion as AccordionPrimitive } from "radix-ui";
import type React from "react";
import { useEffect, useId, useRef, useState } from "react";
import { LIST_CARD } from "@/components/card";
import { useSyncContext } from "@/contexts/sync-context";
import { useTheme } from "@/contexts/theme-context";
import { SecretStorageUnavailableError } from "@/services/secure-store";
import {
	NATIVE_SYNC_ENABLED,
	openBrowserSignIn,
	PASTED_CODE_MESSAGES,
	parsePastedCode,
	requestPasswordReset,
	SIGN_IN_FAILED_MESSAGE,
} from "@/services/sync";
import { PhoneSignInDialog } from "./phone-sign-in-dialog";

/** A phone has nothing to scan its own screen with; tablets and e-ink readers keep the option. */
function isPhone(): boolean {
	const shortSide = Math.min(window.screen.width, window.screen.height);
	return shortSide < 600 && window.matchMedia("(pointer: coarse)").matches;
}

type Pane = "email" | "code";

const ROW =
	"flex min-h-14 w-full items-center gap-3 px-4 py-3 text-left outline-none transition-colors duration-150 hover:bg-muted/60 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset disabled:opacity-50";
const PANE = "flex flex-col gap-3 border-border border-t px-4 pt-3 pb-4 md:pl-16";

function RowIcon({ icon: Icon, isSolid }: { icon: LucideIcon; isSolid?: boolean }) {
	return (
		<span
			className={cn(
				"flex size-9 shrink-0 items-center justify-center rounded-full",
				isSolid ? "bg-primary text-primary-foreground" : "bg-primary/10 text-primary",
			)}
		>
			<Icon className="size-5" />
		</span>
	);
}

function RowText({ title, subtitle, id }: { title: string; subtitle: string; id: string }) {
	return (
		<span className="flex min-w-0 flex-1 flex-col">
			<span className="font-medium text-foreground text-sm">{title}</span>
			<span id={id} className="text-muted-foreground text-xs">
				{subtitle}
			</span>
		</span>
	);
}

function PaneRow({
	value,
	icon,
	title,
	label,
	subtitle,
	children,
	contentRef,
}: {
	value: Pane;
	icon: LucideIcon;
	title: string;
	/** The accessible name, when it says more than the visible title. */
	label?: string;
	subtitle: string;
	children: React.ReactNode;
	contentRef: React.Ref<HTMLDivElement>;
}) {
	const subtitleId = useId();
	return (
		<AccordionPrimitive.Item value={value}>
			<AccordionPrimitive.Header className="m-0">
				<AccordionPrimitive.Trigger
					aria-label={label ?? title}
					aria-describedby={subtitleId}
					className={cn(ROW, "group")}
				>
					<RowIcon icon={icon} />
					<RowText title={title} subtitle={subtitle} id={subtitleId} />
					<ChevronDown className="size-4 shrink-0 text-muted-foreground transition-transform duration-200 group-data-[state=open]:rotate-180" />
				</AccordionPrimitive.Trigger>
			</AccordionPrimitive.Header>
			<AccordionPrimitive.Content
				ref={contentRef}
				className="overflow-hidden data-[state=closed]:animate-accordion-up data-[state=open]:animate-accordion-down"
			>
				<div className={PANE}>{children}</div>
			</AccordionPrimitive.Content>
		</AccordionPrimitive.Item>
	);
}

/**
 * Native sign-in as one list of equal ways in: the browser (Google, Discord and sign-up),
 * the phone code, email and password, and a code from the browser for when its hand-over
 * did not reach the app. Email and code open in place, one at a time. Native builds and
 * the desktop app only: the web build is signed in by the site's own cookie session.
 */
export function SignInOptions({
	beforeBrowserSignIn,
	offersCode = true,
	className,
}: {
	/** Runs before the browser opens, e.g. to finish onboarding first. */
	beforeBrowserSignIn?: () => Promise<void> | void;
	/** Off where the browser sign-in leaves this screen, so a code has nowhere to go. */
	offersCode?: boolean;
	className?: string;
}) {
	const { isEinkMode } = useTheme();
	const id = useId();
	const [openPane, setOpenPane] = useState<Pane | "">("");
	const [isOpeningBrowser, setIsOpeningBrowser] = useState(false);
	const [isPhoneDialogOpen, setIsPhoneDialogOpen] = useState(false);
	const [browserError, setBrowserError] = useState<string | null>(null);
	const [isFormPending, setIsFormPending] = useState(false);
	const emailRef = useRef<HTMLDivElement>(null);
	const codeRef = useRef<HTMLDivElement>(null);

	// A pane opens under the fold on a short window; without this the row looks dead.
	useEffect(() => {
		const pane = openPane === "email" ? emailRef : openPane === "code" ? codeRef : null;
		pane?.current?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
	}, [openPane]);

	if (!NATIVE_SYNC_ENABLED) return null;

	const handleBrowserSignIn = async () => {
		setIsOpeningBrowser(true);
		setBrowserError(null);
		try {
			await beforeBrowserSignIn?.();
			await openBrowserSignIn();
		} catch (err) {
			setBrowserError(
				err instanceof SecretStorageUnavailableError
					? err.message
					: "Couldn't open a browser on this device.",
			);
		} finally {
			setIsOpeningBrowser(false);
		}
	};

	const showPhoneRow = isEinkMode || !isPhone();

	const browserRow = (
		<div key="browser">
			<button
				type="button"
				aria-label="Continue in your browser"
				aria-describedby={`${id}-browser`}
				aria-busy={isOpeningBrowser}
				onClick={handleBrowserSignIn}
				disabled={isOpeningBrowser}
				className={ROW}
			>
				<RowIcon icon={Globe} isSolid={!isEinkMode} />
				<RowText
					id={`${id}-browser`}
					title="Continue in your browser"
					subtitle="Google, Discord or email. New here? Create your account there too."
				/>
				<span
					aria-hidden="true"
					className={cn(
						buttonVariants({ size: "sm" }),
						"pointer-events-none hidden md:inline-flex",
					)}
				>
					<BusyLabel isBusy={isOpeningBrowser} label="Open browser" busyLabel="Opening browser…" />
					<ArrowRight />
				</span>
				<ArrowRight className="size-5 shrink-0 text-primary md:hidden" />
			</button>
			{browserError && <FieldError className="px-4 pb-3">{browserError}</FieldError>}
		</div>
	);

	// Typing on e-ink is slow and its browser often can't render the site; the phone does the work.
	const phoneRow = showPhoneRow && (
		<button
			key="phone"
			type="button"
			aria-label="Sign in with your phone"
			aria-describedby={`${id}-phone`}
			onClick={() => setIsPhoneDialogOpen(true)}
			className={ROW}
		>
			<RowIcon icon={Smartphone} isSolid={isEinkMode} />
			<RowText
				id={`${id}-phone`}
				title="Sign in with your phone"
				subtitle="Scan a code with your phone and confirm there."
			/>
			<ChevronRight className="size-4 shrink-0 text-muted-foreground" />
		</button>
	);

	return (
		<div className={className}>
			<AccordionPrimitive.Root
				type="single"
				collapsible
				value={openPane}
				onValueChange={(value) => {
					if (!isFormPending) setOpenPane(value as Pane | "");
				}}
				className={LIST_CARD}
			>
				{isEinkMode ? [phoneRow, browserRow] : [browserRow, phoneRow]}
				<PaneRow
					value="email"
					icon={Mail}
					title="Email and password"
					label="Sign in with email and password"
					subtitle="Sign in right here."
					contentRef={emailRef}
				>
					<EmailForm onPendingChange={setIsFormPending} />
				</PaneRow>
				{offersCode && (
					<PaneRow
						value="code"
						icon={ClipboardPaste}
						title="Enter code from your browser"
						subtitle="When the browser signed you in but the app didn't open."
						contentRef={codeRef}
					>
						<CodeForm onPendingChange={setIsFormPending} />
					</PaneRow>
				)}
			</AccordionPrimitive.Root>
			<PhoneSignInDialog open={isPhoneDialogOpen} onOpenChange={setIsPhoneDialogOpen} />
		</div>
	);
}

function EmailForm({ onPendingChange }: { onPendingChange: (pending: boolean) => void }) {
	const { signInWithPassword } = useSyncContext();
	const id = useId();
	const [email, setEmail] = useState("");
	const [password, setPassword] = useState("");
	const [isPending, setIsPending] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [isResetMode, setIsResetMode] = useState(false);
	const [resetSentTo, setResetSentTo] = useState<string | null>(null);

	const canSubmit = email.trim() !== "" && (isResetMode || password !== "") && !isPending;

	const setPending = (pending: boolean) => {
		setIsPending(pending);
		onPendingChange(pending);
	};

	const handleSubmit = async (e: React.SyntheticEvent<HTMLFormElement>) => {
		e.preventDefault();
		if (!canSubmit) return;
		setPending(true);
		setError(null);
		try {
			if (isResetMode) {
				await requestPasswordReset(email.trim());
				setResetSentTo(email.trim());
			} else {
				await signInWithPassword(email.trim(), password);
				setPassword("");
			}
		} catch (err) {
			setError(err instanceof Error ? err.message : SIGN_IN_FAILED_MESSAGE);
		} finally {
			setPending(false);
		}
	};

	return (
		<form onSubmit={handleSubmit} className="flex flex-col gap-3" noValidate>
			<Field>
				<FieldLabel htmlFor={`${id}-email`}>Email</FieldLabel>
				<InputHitArea>
					<Input
						id={`${id}-email`}
						type="email"
						inputMode="email"
						autoComplete="email"
						autoCapitalize="none"
						autoCorrect="off"
						spellCheck={false}
						placeholder="you@example.com"
						value={email}
						onChange={(e) => {
							setEmail(e.target.value);
							setError(null);
						}}
						disabled={isPending}
					/>
				</InputHitArea>
			</Field>
			{!isResetMode && (
				<Field>
					<FieldLabel htmlFor={`${id}-password`}>Password</FieldLabel>
					<InputHitArea>
						<Input
							id={`${id}-password`}
							type="password"
							autoComplete="current-password"
							placeholder="••••••••"
							value={password}
							onChange={(e) => {
								setPassword(e.target.value);
								setError(null);
							}}
							disabled={isPending}
						/>
					</InputHitArea>
				</Field>
			)}
			{error && <FieldError>{error}</FieldError>}
			{resetSentTo ? (
				<p role="status" className="m-0 text-muted-foreground text-sm">
					If {resetSentTo} has an account, a link to set a new password is on its way. Open it, then
					sign in here with the new password.
				</p>
			) : (
				<Button type="submit" className="w-full md:w-fit" disabled={!canSubmit}>
					{isResetMode ? (
						<BusyLabel isBusy={isPending} label="Send reset link" busyLabel="Sending…" />
					) : (
						<BusyLabel isBusy={isPending} label="Sign in" busyLabel="Signing in…" />
					)}
				</Button>
			)}
			<Button
				type="button"
				variant="link"
				// Flush with the fields on desktop: the button's padding and border would indent it.
				className="self-center md:self-start md:border-0 md:px-0"
				disabled={isPending}
				onClick={() => {
					setIsResetMode(!isResetMode);
					setResetSentTo(null);
					setError(null);
				}}
			>
				{isResetMode ? "Back to sign in" : "Forgot password?"}
			</Button>
		</form>
	);
}

function canReadClipboard(): boolean {
	return typeof navigator !== "undefined" && typeof navigator.clipboard?.readText === "function";
}

const CLIPBOARD_ERROR = "Couldn't read the clipboard. Paste the code into the field instead.";
const LONGEST_CODE_ERROR = [...Object.values(PASTED_CODE_MESSAGES), CLIPBOARD_ERROR].reduce(
	(a, b) => (b.length > a.length ? b : a),
);

function CodeForm({ onPendingChange }: { onPendingChange: (pending: boolean) => void }) {
	const { signInWithCode } = useSyncContext();
	const id = useId();
	const [code, setCode] = useState("");
	const [isPending, setIsPending] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const pasteRef = useRef<HTMLButtonElement>(null);

	const check = (value: string) => {
		if (value.trim() && !parsePastedCode(value)) setError(PASTED_CODE_MESSAGES["not-a-code"]);
	};

	const handleSubmit = async (e: React.SyntheticEvent<HTMLFormElement>) => {
		e.preventDefault();
		if (!code.trim() || isPending) return;
		if (!parsePastedCode(code)) {
			setError(PASTED_CODE_MESSAGES["not-a-code"]);
			return;
		}
		setIsPending(true);
		onPendingChange(true);
		setError(null);
		try {
			await signInWithCode(code);
			setCode("");
		} catch (err) {
			setError(err instanceof Error ? err.message : SIGN_IN_FAILED_MESSAGE);
		} finally {
			setIsPending(false);
			onPendingChange(false);
		}
	};

	const handlePaste = async () => {
		try {
			const text = await navigator.clipboard.readText();
			setCode(text.trim());
			setError(null);
			check(text);
		} catch {
			setError(CLIPBOARD_ERROR);
		}
	};

	const errorId = `${id}-error`;
	return (
		<form onSubmit={handleSubmit} className="flex flex-col gap-3" noValidate>
			<Field>
				<FieldLabel htmlFor={`${id}-code`}>Code from the browser page</FieldLabel>
				<InputHitArea>
					<Input
						id={`${id}-code`}
						className="font-mono"
						autoComplete="off"
						autoCapitalize="none"
						autoCorrect="off"
						spellCheck={false}
						value={code}
						aria-invalid={error ? true : undefined}
						aria-describedby={error ? errorId : `${id}-help`}
						onChange={(e) => {
							setCode(e.target.value);
							setError(null);
						}}
						onBlur={(e) => {
							// Paste replaces the field, so a half-typed code is not worth an error first.
							if (e.relatedTarget !== pasteRef.current) check(e.target.value);
						}}
						disabled={isPending}
					/>
				</InputHitArea>
				{/* Error and help share one cell, sized for the longest error, so the buttons never move. */}
				<div className="grid *:[grid-area:1/1]">
					<div aria-hidden className="invisible text-sm">
						{LONGEST_CODE_ERROR}
					</div>
					{error ? (
						<FieldError id={errorId}>{error}</FieldError>
					) : (
						<FieldDescription id={`${id}-help`} className="text-xs">
							Start with Continue in your browser, then copy the code the page shows.
						</FieldDescription>
					)}
				</div>
			</Field>
			<div className="flex items-center gap-3">
				<Button type="submit" className="flex-1 md:flex-none" disabled={!code.trim() || isPending}>
					<BusyLabel isBusy={isPending} label="Sign in" busyLabel="Signing in…" />
				</Button>
				{canReadClipboard() && (
					<Button
						ref={pasteRef}
						type="button"
						variant="ghost"
						onClick={handlePaste}
						disabled={isPending}
					>
						Paste
					</Button>
				)}
			</div>
		</form>
	);
}
