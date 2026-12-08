import {
	AVATAR_MAX_BYTES,
	AVATAR_MIME_TYPES,
	avatarErrorMessage,
	BIO_MAX_LENGTH,
	DISPLAY_NAME_MAX_LENGTH,
	HANDLE_CHANGE_COOLDOWN_DAYS,
	HANDLE_MAX_LENGTH,
	HANDLE_RELEASE_HOLD_DAYS,
	handleClaimFailureMessage,
	normalizeHandle,
	type OwnSocialProfile,
	textValidationMessage,
	validateBio,
	validateDisplayName,
	validateHandle,
} from "@lesefluss/core";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@lesefluss/ui/alert-dialog";
import { Input, InputHitArea } from "@lesefluss/ui/input";
import { SocialAvatar } from "@lesefluss/ui/social-avatar";
import { useQueryClient } from "@tanstack/react-query";
import { useBlocker, useRouter } from "@tanstack/react-router";
import { Camera, Eye, ImagePlus, Loader2, Lock, Shield, Trash2, UserRound } from "lucide-react";
import type React from "react";
import { useEffect, useRef, useState } from "react";
import { ActionSheet, type ActionSheetItem } from "@/components/action-sheet";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { NavRow } from "@/components/settings/settings-row";
import { SettingsSection } from "@/components/settings/settings-section";
import { useHandleAvailability } from "@/components/social/handle-claim-step";
import { toast } from "@/components/toast";
import { BookEditLayout, UnsavedMark, useIsWideLayout } from "@/pages/library/book-edit-layout";
import { socialKeys } from "@/services/db/hooks/query-keys";
import { useIsOnline } from "@/services/social/cache";
import {
	claimFailure,
	SAVE_FAILED_MESSAGE,
	socialErrorBody,
	useClaimHandle,
	useSetAvatarSource,
	useUpdateSocialProfile,
	useUploadAvatar,
} from "@/services/social/profile";
import { formatDate } from "@/utils/date-utils";

const DAY_MS = 86_400_000;

/** The picture as it will be once saved; nothing reaches the server before Save. */
export type AvatarDraft =
	| { kind: "keep" }
	| { kind: "file"; file: File; previewUrl: string }
	| { kind: "account" }
	| { kind: "none" };

/** Why a picked file cannot be a picture, checked before anything is sent. */
export function avatarFileProblem(file: Pick<File, "type" | "size">): string | null {
	if (!(AVATAR_MIME_TYPES as readonly string[]).includes(file.type)) {
		return avatarErrorMessage("unsupported_image");
	}
	if (file.size > AVATAR_MAX_BYTES) return avatarErrorMessage("too_large");
	return null;
}

/** When the handle may change again, or null when it may now. */
export function handleUnlocksAt(profile: OwnSocialProfile, now: number): number | null {
	if (profile.handleChangedAt === null) return null;
	const at = profile.handleChangedAt + HANDLE_CHANGE_COOLDOWN_DAYS * DAY_MS;
	return at > now ? at : null;
}

function saveFailureMessage(step: "handle" | "profile" | "avatar", err: unknown): string {
	const body = socialErrorBody(err);
	if (step === "handle") return handleClaimFailureMessage(claimFailure(err), body.retryAfterDays);
	if (step === "avatar") return avatarErrorMessage(body.reason);
	return SAVE_FAILED_MESSAGE;
}

function useObjectUrlCleanup(avatar: AvatarDraft) {
	useEffect(() => {
		if (avatar.kind !== "file") return;
		return () => URL.revokeObjectURL(avatar.previewUrl);
	}, [avatar]);
}

function AvatarField({
	profile,
	name,
	avatar,
	onChange,
}: {
	profile: OwnSocialProfile;
	name: string;
	avatar: AvatarDraft;
	onChange: (next: AvatarDraft) => void;
}) {
	const fileInput = useRef<HTMLInputElement>(null);
	const [isMenuOpen, setIsMenuOpen] = useState(false);
	useObjectUrlCleanup(avatar);

	// The account picture's URL is only known once the server has fetched it.
	const shownUrl =
		avatar.kind === "file" ? avatar.previewUrl : avatar.kind === "keep" ? profile.avatarUrl : null;
	const hasPicture = avatar.kind === "file" || avatar.kind === "account" || !!shownUrl;

	const pick = (e: React.ChangeEvent<HTMLInputElement>) => {
		const file = e.target.files?.[0];
		e.target.value = "";
		if (!file) return;
		const problem = avatarFileProblem(file);
		if (problem) return void toast.error(problem);
		onChange({ kind: "file", file, previewUrl: URL.createObjectURL(file) });
	};

	const items: ActionSheetItem[] = [
		{ label: "Choose a picture", icon: ImagePlus, onSelect: () => fileInput.current?.click() },
		...(profile.hasAccountPicture
			? [
					{
						label: "Use my account picture",
						icon: UserRound,
						onSelect: () => onChange({ kind: "account" }),
					},
				]
			: []),
		...(hasPicture
			? [
					{
						label: "Remove picture",
						icon: Trash2,
						destructive: true,
						onSelect: () => onChange({ kind: "none" }),
					},
				]
			: []),
	];

	return (
		<div className="flex flex-col items-center gap-2 py-2">
			<input
				ref={fileInput}
				type="file"
				accept={AVATAR_MIME_TYPES.join(",")}
				onChange={pick}
				className="hidden"
				data-testid="avatar-file"
			/>
			<button
				type="button"
				onClick={() => setIsMenuOpen(true)}
				className="flex flex-col items-center gap-2 rounded-2xl px-2 pt-1"
			>
				<span className="relative">
					<SocialAvatar
						name={name || profile.name}
						avatarUrl={shownUrl}
						className="size-24 text-2xl"
					/>
					<span className="absolute right-0 bottom-0 flex size-8 items-center justify-center rounded-full border-2 border-background bg-primary text-primary-foreground">
						<Camera className="size-4" />
					</span>
				</span>
				<span className="flex min-h-11 items-center font-medium text-primary text-sm">
					{hasPicture ? "Change picture" : "Add a picture"}
				</span>
			</button>
			<p className="m-0 text-center text-muted-foreground text-xs">
				{avatar.kind === "account"
					? "Your account picture is used once you save."
					: "JPEG, PNG or WebP up to 5 MB. Resized and stripped of metadata."}
			</p>
			<ActionSheet
				open={isMenuOpen}
				onOpenChange={setIsMenuOpen}
				title="Profile picture"
				items={items}
			/>
		</div>
	);
}

function FieldLabel({ htmlFor, children }: { htmlFor: string; children: React.ReactNode }) {
	return (
		<label htmlFor={htmlFor} className="font-medium text-foreground text-sm">
			{children}
		</label>
	);
}

export function SocialProfileEdit({ profile }: { profile: OwnSocialProfile }) {
	const router = useRouter();
	const queryClient = useQueryClient();
	const isWide = useIsWideLayout();
	const isOnline = useIsOnline();
	const claim = useClaimHandle();
	const update = useUpdateSocialProfile();
	const upload = useUploadAvatar();
	const setSource = useSetAvatarSource();

	const [name, setName] = useState(profile.name);
	const [handle, setHandle] = useState(profile.handle ?? "");
	const [bio, setBio] = useState(profile.bio ?? "");
	const [avatar, setAvatar] = useState<AvatarDraft>({ kind: "keep" });
	const [isNameTouched, setIsNameTouched] = useState(false);
	const [isConfirmingHandle, setIsConfirmingHandle] = useState(false);
	const [isSaving, setIsSaving] = useState(false);
	const isLeavingRef = useRef(false);

	const trimmedName = name.trim();
	const trimmedBio = bio.trim();
	const unlocksAt = handleUnlocksAt(profile, Date.now());
	const isHandleChanged = normalizeHandle(handle) !== profile.handle;
	const availability = useHandleAvailability(handle, profile.handle);
	const nameValidation = validateDisplayName(trimmedName);
	const bioValidation = validateBio(trimmedBio);
	const nameError =
		isNameTouched && !nameValidation.ok
			? textValidationMessage("name", nameValidation.reason)
			: null;
	const bioError = bioValidation.ok ? null : textValidationMessage("bio", bioValidation.reason);

	const isNameChanged = trimmedName !== profile.name;
	const isBioChanged = trimmedBio !== (profile.bio ?? "");
	const isDirty = isNameChanged || isBioChanged || isHandleChanged || avatar.kind !== "keep";
	const isHandleReady =
		!isHandleChanged || (validateHandle(handle).ok && availability?.state === "available");
	const canSave =
		isDirty && nameValidation.ok && bioValidation.ok && isHandleReady && isOnline && !isSaving;

	const blocker = useBlocker({
		shouldBlockFn: () => isDirty && !isLeavingRef.current,
		enableBeforeUnload: () => isDirty && !isLeavingRef.current,
		withResolver: true,
	});

	const leave = () => {
		if (router.history.canGoBack()) router.history.back();
		else
			void router.navigate({
				to: "/tabs/social/profile/$userId",
				params: { userId: profile.userId },
				replace: true,
			});
	};

	const save = async () => {
		setIsSaving(true);
		let step: "handle" | "profile" | "avatar" = "handle";
		try {
			if (isHandleChanged) await claim.mutateAsync({ handle, name: trimmedName });
			step = "profile";
			const patch = {
				...(isNameChanged && !isHandleChanged ? { name: trimmedName } : {}),
				...(isBioChanged ? { bio: trimmedBio } : {}),
			};
			if (Object.keys(patch).length > 0) await update.mutateAsync(patch);
			step = "avatar";
			if (avatar.kind === "file") await upload.mutateAsync(avatar.file);
			else if (avatar.kind !== "keep") await setSource.mutateAsync({ source: avatar.kind });
		} catch (err) {
			// What was saved before the failure stays saved; the form keeps the rest for a retry.
			setIsSaving(false);
			toast.error(saveFailureMessage(step, err));
			return;
		}
		setIsSaving(false);
		// The profile page we return to would show the old header until its own refetch.
		for (const asFriend of [false, true]) {
			void queryClient.invalidateQueries({
				queryKey: socialKeys.profileView(profile.userId, asFriend),
			});
		}
		isLeavingRef.current = true;
		toast.success("Profile saved.");
		leave();
	};

	const requestSave = () => {
		if (!canSave) return;
		if (isHandleChanged) setIsConfirmingHandle(true);
		else void save();
	};

	const handleHint = unlocksAt
		? `You can change your handle again on ${formatDate(unlocksAt)}.`
		: availability?.state === "unavailable"
			? handleClaimFailureMessage(availability.reason, availability.retryAfterDays)
			: availability?.state === "available"
				? "Available."
				: `Once every ${HANDLE_CHANGE_COOLDOWN_DAYS} days. Letters, digits and underscores.`;

	return (
		<BookEditLayout
			title="Edit profile"
			status={isDirty ? <UnsavedMark isWide={isWide} /> : null}
			cancelLabel="Cancel"
			saveLabel="Save"
			onCancel={leave}
			onSave={requestSave}
			canSave={canSave}
			isSaving={isSaving}
			isBusy={isSaving}
		>
			<AvatarField profile={profile} name={trimmedName} avatar={avatar} onChange={setAvatar} />

			<SettingsSection title="Profile">
				<div className="flex flex-col gap-2 px-4 py-3">
					<FieldLabel htmlFor="social-display-name">Display name</FieldLabel>
					<InputHitArea>
						<Input
							id="social-display-name"
							value={name}
							onChange={(e) => setName(e.target.value)}
							onBlur={() => setIsNameTouched(true)}
							maxLength={DISPLAY_NAME_MAX_LENGTH}
						/>
					</InputHitArea>
					{nameError && <p className="m-0 text-destructive text-xs">{nameError}</p>}
				</div>
				<div className="flex flex-col gap-2 px-4 py-3">
					<FieldLabel htmlFor="social-handle">Handle</FieldLabel>
					<div className="relative">
						<span className="pointer-events-none absolute top-1/2 left-3 z-10 -translate-y-1/2 text-muted-foreground text-sm">
							@
						</span>
						<InputHitArea>
							<Input
								id="social-handle"
								value={handle}
								onChange={(e) => setHandle(e.target.value.replace(/\s/g, ""))}
								maxLength={HANDLE_MAX_LENGTH}
								disabled={unlocksAt !== null}
								autoCapitalize="none"
								autoCorrect="off"
								spellCheck={false}
								className="pr-9 pl-7"
							/>
						</InputHitArea>
						{unlocksAt !== null ? (
							<Lock className="absolute top-1/2 right-3 size-4 -translate-y-1/2 text-muted-foreground" />
						) : (
							availability?.state === "checking" && (
								<Loader2 className="absolute top-1/2 right-3 size-4 -translate-y-1/2 animate-spin text-muted-foreground" />
							)
						)}
					</div>
					<p
						className={
							!unlocksAt && availability?.state === "unavailable"
								? "m-0 text-destructive text-xs"
								: "m-0 text-muted-foreground text-xs"
						}
					>
						{handleHint}
					</p>
				</div>
				<div className="flex flex-col gap-2 px-4 py-3">
					<FieldLabel htmlFor="social-bio">Bio</FieldLabel>
					<textarea
						id="social-bio"
						value={bio}
						onChange={(e) => setBio(e.target.value)}
						maxLength={BIO_MAX_LENGTH}
						rows={3}
						className="field-sizing-content min-h-20 w-full resize-none rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
					/>
					<div className="flex justify-between text-xs">
						<span className="text-destructive">{bioError}</span>
						<span
							className={
								[...bio].length >= BIO_MAX_LENGTH ? "text-warning" : "text-muted-foreground"
							}
						>
							{[...bio].length}/{BIO_MAX_LENGTH}
						</span>
					</div>
				</div>
			</SettingsSection>

			<SettingsSection title="Privacy">
				<NavRow
					icon={Shield}
					title="Who sees what"
					subtitle={
						profile.visibility === "friends"
							? "Friends see your profile and the sections you leave on."
							: "Private: friends see only your name, handle and picture."
					}
					to="/tabs/settings/social/visibility"
				/>
				<NavRow
					icon={Eye}
					title="Preview as a friend"
					subtitle="See your profile exactly as a friend sees it."
					to="/tabs/social/profile/$userId"
					params={{ userId: profile.userId }}
					search={{ as: "friend" }}
				/>
				<p className="m-0 px-4 py-3 text-muted-foreground text-xs">
					Your name, handle and picture are shown to anyone you connect with, whatever you choose
					here.
				</p>
			</SettingsSection>

			<ConfirmDialog
				open={isConfirmingHandle}
				onOpenChange={setIsConfirmingHandle}
				title={`Change your handle to @${normalizeHandle(handle)}?`}
				description={`You can't change it again for ${HANDLE_CHANGE_COOLDOWN_DAYS} days. @${profile.handle} stays reserved for you for ${HANDLE_RELEASE_HOLD_DAYS} days.`}
				confirmLabel="Change handle"
				onConfirm={() => void save()}
			/>
			<AlertDialog
				open={blocker.status === "blocked"}
				onOpenChange={(open) => {
					if (!open) blocker.reset?.();
				}}
			>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>Discard changes?</AlertDialogTitle>
						<AlertDialogDescription>Your profile edits aren't saved yet.</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel>Keep editing</AlertDialogCancel>
						<AlertDialogAction variant="destructive" onClick={() => blocker.proceed?.()}>
							Discard
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</BookEditLayout>
	);
}
