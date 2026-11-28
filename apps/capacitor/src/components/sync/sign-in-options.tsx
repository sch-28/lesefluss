import { Button } from "@lesefluss/ui/button";
import { Field, FieldError, FieldLabel } from "@lesefluss/ui/field";
import { Input, InputHitArea } from "@lesefluss/ui/input";
import { cn } from "@lesefluss/ui/utils";
import { ArrowRight, ChevronDown, Globe, type LucideIcon, Smartphone } from "lucide-react";
import type React from "react";
import { useEffect, useId, useRef, useState } from "react";
import { CARD_SURFACE } from "@/components/card";
import { useSyncContext } from "@/contexts/sync-context";
import { useTheme } from "@/contexts/theme-context";
import { SecretStorageUnavailableError } from "@/services/secure-store";
import {
	NATIVE_SYNC_ENABLED,
	openBrowserSignIn,
	requestPasswordReset,
	SIGN_IN_FAILED_MESSAGE,
} from "@/services/sync";
import { IS_DESKTOP } from "@/utils/platform";
import { PhoneSignInDialog } from "./phone-sign-in-dialog";

/** A phone has nothing to scan its own screen with; tablets and e-ink readers keep the option. */
function isPhone(): boolean {
	const shortSide = Math.min(window.screen.width, window.screen.height);
	return shortSide < 600 && window.matchMedia("(pointer: coarse)").matches;
}

type SignInOption = {
	icon: LucideIcon;
	title: string;
	description: string;
	onClick: () => void;
	disabled?: boolean;
	error?: string | null;
};

function PrimaryOption({ icon: Icon, title, description, onClick, disabled, error }: SignInOption) {
	const descriptionId = useId();
	return (
		<div className="flex flex-col items-center gap-2">
			<Button
				type="button"
				wrapLabel
				className="w-full md:w-fit"
				aria-describedby={descriptionId}
				onClick={onClick}
				disabled={disabled}
			>
				<Icon className="size-5" />
				<span className="flex-1 text-left">{title}</span>
				<ArrowRight className="size-5" />
			</Button>
			<p id={descriptionId} className="m-0 px-1 text-center text-muted-foreground text-xs">
				{description}
			</p>
			{error && <FieldError>{error}</FieldError>}
		</div>
	);
}

function SecondaryOption({
	icon: Icon,
	title,
	description,
	onClick,
	disabled,
	error,
}: SignInOption) {
	const descriptionId = useId();
	return (
		<div className="flex flex-col gap-2">
			<button
				type="button"
				aria-label={title}
				aria-describedby={descriptionId}
				onClick={onClick}
				disabled={disabled}
				className={cn(
					CARD_SURFACE,
					"flex w-full items-center gap-3 p-3 text-left transition-colors hover:bg-muted/60 disabled:opacity-50",
				)}
			>
				<span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
					<Icon className="size-5" />
				</span>
				<span className="flex flex-1 flex-col">
					<span className="font-medium text-foreground text-sm">{title}</span>
					<span id={descriptionId} className="text-muted-foreground text-xs">
						{description}
					</span>
				</span>
			</button>
			{error && <FieldError>{error}</FieldError>}
		</div>
	);
}

/**
 * Native sign-in. The browser (covers Google, Discord and sign-up) and the
 * phone code are the main paths; email + password in the app is the fallback
 * for devices with neither. Native builds only: the web build is signed in by
 * the site's own cookie session. The desktop has no password form: the server
 * never trusts its window's origin (app://localhost) for one.
 */
export function SignInOptions({
	beforeBrowserSignIn,
	className,
}: {
	/** Runs before the browser opens, e.g. to finish onboarding first. */
	beforeBrowserSignIn?: () => Promise<void> | void;
	className?: string;
}) {
	const { signInWithPassword } = useSyncContext();
	const { isEinkMode } = useTheme();
	const id = useId();
	const [email, setEmail] = useState("");
	const [password, setPassword] = useState("");
	const [isPending, setIsPending] = useState(false);
	const [isOpeningBrowser, setIsOpeningBrowser] = useState(false);
	const [isPhoneDialogOpen, setIsPhoneDialogOpen] = useState(false);
	const [isEmailFormOpen, setIsEmailFormOpen] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [browserError, setBrowserError] = useState<string | null>(null);
	const [isResetMode, setIsResetMode] = useState(false);
	const [resetSentTo, setResetSentTo] = useState<string | null>(null);
	const emailFormRef = useRef<HTMLFormElement>(null);

	// The form opens under the fold on a short window; without this the toggle looks dead.
	useEffect(() => {
		if (isEmailFormOpen)
			emailFormRef.current?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
	}, [isEmailFormOpen]);

	if (!NATIVE_SYNC_ENABLED) return null;

	const canSubmit = email.trim() !== "" && (isResetMode || password !== "") && !isPending;

	const handleSubmit = async (e: React.SyntheticEvent<HTMLFormElement>) => {
		e.preventDefault();
		if (!canSubmit) return;
		setIsPending(true);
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
			setIsPending(false);
		}
	};

	const submitLabel = isResetMode
		? isPending
			? "Sending…"
			: "Send reset link"
		: isPending
			? "Signing in…"
			: "Sign in";

	const switchResetMode = (on: boolean) => {
		setIsResetMode(on);
		setResetSentTo(null);
		setError(null);
	};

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

	const browserOption: SignInOption = {
		icon: Globe,
		title: isOpeningBrowser ? "Opening browser…" : "Continue in your browser",
		description: "Google, Discord or email. New here? Create your account there too.",
		onClick: handleBrowserSignIn,
		disabled: isOpeningBrowser,
		error: browserError,
	};

	const phoneOption: SignInOption = {
		icon: Smartphone,
		title: "Sign in with your phone",
		description: "Scan a code with your phone and confirm there. Nothing to type on this screen.",
		onClick: () => setIsPhoneDialogOpen(true),
	};

	// Typing on e-ink is slow and its browser often can't render the site; the phone does the work.
	const [primary, secondary] = isEinkMode
		? [phoneOption, browserOption]
		: [browserOption, isPhone() ? null : phoneOption];

	return (
		<div className={cn("flex flex-col gap-4", className)}>
			<PrimaryOption {...primary} />
			{secondary && <SecondaryOption {...secondary} />}

			{!IS_DESKTOP && (
				<div className="mt-2 flex flex-col items-center gap-1">
					<p className="m-0 text-muted-foreground text-xs">No browser or phone at hand?</p>
					<Button
						type="button"
						variant="ghost"
						wrapLabel
						className="max-w-full text-center"
						aria-expanded={isEmailFormOpen}
						aria-controls={isEmailFormOpen ? `${id}-email-form` : undefined}
						disabled={isPending}
						onClick={() => {
							setIsEmailFormOpen((open) => !open);
							setError(null);
						}}
					>
						Sign in with email and password
						<ChevronDown className={cn("transition-transform", isEmailFormOpen && "rotate-180")} />
					</Button>
				</div>
			)}

			{isEmailFormOpen && (
				<form
					ref={emailFormRef}
					id={`${id}-email-form`}
					onSubmit={handleSubmit}
					className="flex flex-col gap-3"
					noValidate
				>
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
							If {resetSentTo} has an account, a link to set a new password is on its way. Open it,
							then sign in here with the new password.
						</p>
					) : (
						<Button type="submit" className="w-full md:w-fit" disabled={!canSubmit}>
							{submitLabel}
						</Button>
					)}
					<Button
						type="button"
						variant="link"
						className="self-center"
						disabled={isPending}
						onClick={() => switchResetMode(!isResetMode)}
					>
						{isResetMode ? "Back to sign in" : "Forgot password?"}
					</Button>
				</form>
			)}
			<PhoneSignInDialog open={isPhoneDialogOpen} onOpenChange={setIsPhoneDialogOpen} />
		</div>
	);
}
