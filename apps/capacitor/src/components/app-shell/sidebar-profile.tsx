import { SocialAvatar } from "@lesefluss/ui/social-avatar";
import { cn } from "@lesefluss/ui/utils";
import { Link } from "@tanstack/react-router";
import { UserRound } from "lucide-react";
import type { ReactNode } from "react";
import { useSyncContext } from "../../contexts/sync-context";
import { useOwnSocialProfile } from "../../services/social/profile";
import { SYNC_ENABLED } from "../../services/sync";

const ROW =
	"flex shrink-0 items-center text-left text-sidebar-foreground no-underline outline-none transition-colors duration-150 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset";
const EXPANDED_ROW = "h-12 gap-3 rounded-lg px-2 hover:bg-sidebar-foreground/5";
const COLLAPSED_ROW = "h-11 w-16 justify-center hover:bg-sidebar-foreground/5";

/**
 * The own avatar at the top of the sidebar footer: opens the own profile, or Lesefluss cloud
 * to sign in. Builds without a sync server have no accounts, so it renders nothing.
 */
export function SidebarProfile({ isCollapsed }: { isCollapsed: boolean }) {
	const { isLoggedIn, isSessionResolved, userEmail } = useSyncContext();
	const profile = useOwnSocialProfile(SYNC_ENABLED && isLoggedIn);
	if (!SYNC_ENABLED) return null;

	const rowClass = cn(ROW, isCollapsed ? COLLAPSED_ROW : EXPANDED_ROW);

	if (!isSessionResolved || (isLoggedIn && profile.isPending)) {
		return (
			<div
				className={cn(rowClass, "hover:bg-transparent")}
				data-testid="sidebar-profile-pending"
				aria-hidden="true"
			>
				<span className="size-8 shrink-0 rounded-full bg-sidebar-foreground/10" />
			</div>
		);
	}

	if (!isLoggedIn) {
		return (
			<Link
				to="/tabs/settings/sync"
				className={rowClass}
				title={isCollapsed ? "Sign in" : undefined}
				aria-label={isCollapsed ? "Sign in" : undefined}
			>
				<span className="flex size-8 shrink-0 items-center justify-center rounded-full border border-muted-foreground border-dashed text-muted-foreground">
					<UserRound className="size-4" />
				</span>
				{!isCollapsed && <RowText title="Sign in" sub="Sync and read with friends" />}
			</Link>
		);
	}

	const own = profile.data;
	const name = own?.name || userEmail || "Your profile";
	const sub = own?.handle ? `@${own.handle}` : (userEmail?.split("@")[0] ?? null);
	const label = `Your profile: ${name}`;
	const avatar = <SocialAvatar name={name} avatarUrl={own?.avatarUrl ?? null} size="sm" />;
	const body = (
		<>
			{avatar}
			{!isCollapsed && <RowText title={name} sub={sub} />}
		</>
	);

	// A failed profile load still leaves the way to Social, where the error shows.
	if (!own) {
		return (
			<Link to="/tabs/social" className={rowClass} title={label} aria-label={label}>
				{body}
			</Link>
		);
	}
	return (
		<Link
			to="/tabs/social/profile/$userId"
			params={{ userId: own.userId }}
			className={rowClass}
			title={label}
			aria-label={label}
		>
			{body}
		</Link>
	);
}

function RowText({ title, sub }: { title: ReactNode; sub: string | null }) {
	return (
		<span className="flex min-w-0 flex-col">
			<span className="truncate font-medium text-sm">{title}</span>
			{sub && <span className="truncate text-muted-foreground text-xs">{sub}</span>}
		</span>
	);
}
