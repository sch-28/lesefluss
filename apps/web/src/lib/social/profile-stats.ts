import {
	bookStatus,
	computeSpeedModel,
	DEFAULT_PROFILE_STATS,
	DEFAULT_PROFILE_STATS_PERIOD,
	deriveMilestones,
	hasWords,
	MIN_MODEL_ACTIVE_MS,
	type Milestones,
	measuredReadingSpeed,
	PROFILE_STAT_KEYS,
	type ProfileSelectedStats,
	type ProfileSpeeds,
	type ProfileStatKey,
	type ProfileStatPeriod,
	type ProfileStats,
	REAL_SITTING_MS,
	readingDayKeys,
	SESSION_PROFILE_STATS,
	SPEED_WINDOWS,
	type SpeedModel,
	type SpeedWindow,
	sittingMinutes,
	streakFromDays,
} from "@lesefluss/core";
import { and, eq, isNotNull, isNull } from "drizzle-orm";
import type { DbExecutor } from "~/db";
import { syncBooks, syncReadingSessions, syncSettings } from "~/db/schema";

/** The owner's synced speed window; recent for an owner who never synced settings. */
export function ownerWindow(stored: string | undefined): SpeedWindow {
	return SPEED_WINDOWS.find((w) => w === stored) ?? "recent";
}

/** Start of the current calendar year in the owner's zone, UTC when none is known. */
export function startOfYear(now: Date, timeZone: string | undefined): Date {
	if (!timeZone) return new Date(Date.UTC(now.getUTCFullYear(), 0, 1));
	const formatter = new Intl.DateTimeFormat("en-US", {
		timeZone,
		hour12: false,
		year: "numeric",
		month: "numeric",
		day: "numeric",
		hour: "numeric",
		minute: "numeric",
	});
	const year = Number(formatter.formatToParts(now).find((p) => p.type === "year")?.value);
	// Take the UTC midnight of 1 January and shift it by the zone's offset at that moment.
	const guess = new Date(Date.UTC(year, 0, 1));
	const parts = formatter.formatToParts(guess);
	const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? "0");
	const localAsUtc = Date.UTC(
		get("year"),
		get("month") - 1,
		get("day"),
		get("hour") % 24,
		get("minute"),
	);
	return new Date(guess.getTime() - (localAsUtc - guess.getTime()));
}

/** `YYYY-MM-DD` of an instant in the owner's zone, UTC when none is known. */
export function dayOf(date: Date | null, timeZone: string | undefined): string | null {
	if (!date) return null;
	return new Intl.DateTimeFormat("en-CA", {
		timeZone: timeZone ?? "UTC",
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	}).format(date);
}

/** The `YYYY-MM-DD` days an instant counts toward in the owner's zone, UTC when none is known.
 *  The last is its own calendar day. */
export function readingDaysOf(date: Date, timeZone: string | undefined): string[] {
	const parts = new Intl.DateTimeFormat("en-CA", {
		timeZone: timeZone ?? "UTC",
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		hourCycle: "h23",
	}).formatToParts(date);
	const part = (type: Intl.DateTimeFormatPartTypes) =>
		parts.find((p) => p.type === type)?.value ?? "";
	return readingDayKeys(`${part("year")}-${part("month")}-${part("day")}`, Number(part("hour")));
}

/** Each mode's speed once it is the owner's own; a mode they don't read, or a stand-in, stays out. */
export function profileSpeeds(model: SpeedModel): ProfileSpeeds {
	const speeds: ProfileSpeeds = {};
	if (model.modesUsed.reading && model.reading.source === "measured") {
		speeds.reading = model.reading.wpm;
	}
	if (model.rsvp && model.rsvp.activeMs >= MIN_MODEL_ACTIVE_MS) speeds.rsvp = model.rsvp.wpm;
	return speeds;
}

function visibleBooksOf(userId: string) {
	return and(
		eq(syncBooks.userId, userId),
		eq(syncBooks.deleted, false),
		eq(syncBooks.hideFromProfile, false),
	);
}

/** The sessions of the owner's visible books, the only ones a profile counts. */
function loadVisibleSessions(exec: DbExecutor, userId: string, books = visibleBooksOf(userId)) {
	return exec
		.select({
			mode: syncReadingSessions.mode,
			wordsRead: syncReadingSessions.wordsRead,
			durationMs: syncReadingSessions.durationMs,
			startedAt: syncReadingSessions.startedAt,
			positionUnit: syncBooks.positionUnit,
		})
		.from(syncReadingSessions)
		.innerJoin(
			syncBooks,
			and(
				eq(syncBooks.userId, syncReadingSessions.userId),
				eq(syncBooks.bookId, syncReadingSessions.bookId),
			),
		)
		.where(
			and(eq(syncReadingSessions.userId, userId), eq(syncReadingSessions.deleted, false), books),
		);
}

type VisibleSession = Awaited<ReturnType<typeof loadVisibleSessions>>[number];

type PositionRow = {
	wordCount: number | null;
	wordPosition: number;
	positionUnit: string | null;
};

/** Words read from book positions: the fallback for owners who never synced a session. */
function positionWordsRead(books: PositionRow[]): number {
	let wordsRead = 0;
	for (const b of books) {
		const wordCount = b.wordCount ?? 0;
		// A page book's position counts pages, never words read.
		if (hasWords(b)) {
			wordsRead += Math.min(b.wordPosition, wordCount > 0 ? wordCount : b.wordPosition);
		}
	}
	return wordsRead;
}

async function speedModelOf(
	exec: DbExecutor,
	userId: string,
	sessions: VisibleSession[],
	now: Date,
): Promise<SpeedModel> {
	// The owner's own window, so a friend sees the number the owner's chip shows.
	const [owner] = await exec
		.select({ speedWindow: syncSettings.speedWindow })
		.from(syncSettings)
		.where(eq(syncSettings.userId, userId))
		.limit(1);
	// Time on a page book reads no words, so it would only slow the speed down.
	return computeSpeedModel(
		sessions.filter(hasWords).map((s) => ({ ...s, startedAt: s.startedAt.getTime() })),
		{ window: ownerWindow(owner?.speedWindow), now: now.getTime() },
	);
}

function streakOf(sessions: VisibleSession[], timeZone: string | undefined, now: Date) {
	const readDays = new Set(
		sessions
			.filter((s) => s.durationMs >= REAL_SITTING_MS)
			.flatMap((s) => readingDaysOf(s.startedAt, timeZone)),
	);
	const openDays = readingDaysOf(now, timeZone);
	return streakFromDays(readDays, openDays[openDays.length - 1] ?? "", openDays[0]);
}

const sittingWords = (sessions: Pick<VisibleSession, "wordsRead">[]) =>
	sessions.reduce((sum, s) => sum + s.wordsRead, 0);

/** Counted by sittings, as the app counts; a jump ahead in a book is no words read. */
export const wordsReadOf = (
	sessions: Pick<VisibleSession, "wordsRead" | "durationMs">[],
	books: PositionRow[],
) =>
	sessions.length > 0
		? sittingWords(sessions.filter((s) => s.durationMs >= REAL_SITTING_MS))
		: positionWordsRead(books);

const sittingMs = (sessions: VisibleSession[]) =>
	sessions.reduce((sum, s) => sum + sittingMinutes(s.durationMs) * 60_000, 0);

/**
 * Aggregate reading stats for one user as their profile shows them. Hidden and
 * deleted books stay out, including the sessions of hidden books. Time and
 * speed are null without synced sessions: missing data is not zero.
 */
export async function profileStatsFor(
	exec: DbExecutor,
	userId: string,
	options: { timeZone?: string; now?: Date } = {},
): Promise<ProfileStats> {
	const now = options.now ?? new Date();
	const yearStart = startOfYear(now, options.timeZone);
	const books = await exec
		.select({
			wordCount: syncBooks.wordCount,
			wordPosition: syncBooks.wordPosition,
			status: syncBooks.status,
			finishedAt: syncBooks.finishedAt,
			firstSittingAt: syncBooks.firstSittingAt,
			positionUnit: syncBooks.positionUnit,
		})
		.from(syncBooks)
		.where(visibleBooksOf(userId));

	let booksFinishedThisYear = 0;
	for (const b of books) {
		const isFinished =
			bookStatus({
				wordCount: b.wordCount ?? 0,
				wordPosition: b.wordPosition,
				positionUnit: b.positionUnit,
				status: b.status,
				finishedAt: b.finishedAt,
				firstSittingAt: b.firstSittingAt,
			}) === "finished";
		if (isFinished && b.finishedAt && b.finishedAt >= yearStart) booksFinishedThisYear++;
	}

	const sessions = await loadVisibleSessions(exec, userId);
	const realSittings = sessions.filter((s) => s.durationMs >= REAL_SITTING_MS);
	const model = await speedModelOf(exec, userId, sessions, now);
	const streak = sessions.length > 0 ? streakOf(sessions, options.timeZone, now) : null;

	return {
		booksFinishedThisYear,
		wordsRead: wordsReadOf(sessions, books),
		readingTimeMs: sessions.length > 0 ? sittingMs(realSittings) : null,
		readingSpeedWpm: measuredReadingSpeed(model),
		speeds: profileSpeeds(model),
		currentStreakDays: streak?.current ?? null,
		longestStreakDays: streak?.longest ?? null,
	};
}

/** The owner's total on their account page, where books hidden from the profile count too. */
export async function ownerWordsRead(
	exec: DbExecutor,
	userId: string,
	books: PositionRow[],
): Promise<number> {
	const own = and(eq(syncBooks.userId, userId), eq(syncBooks.deleted, false));
	return wordsReadOf(await loadVisibleSessions(exec, userId, own), books);
}

export type ProfileStatSelection = { stats: ProfileStatKey[]; period: ProfileStatPeriod };

/** The owner's stored selection in `PROFILE_STAT_KEYS` order: a null column is the default, an empty one shows nothing. */
export function statSelectionOf(
	row:
		| {
				profileStats?: readonly ProfileStatKey[] | null;
				profileStatsPeriod?: ProfileStatPeriod | null;
		  }
		| undefined,
): ProfileStatSelection {
	const chosen = row?.profileStats ?? DEFAULT_PROFILE_STATS;
	return {
		stats: PROFILE_STAT_KEYS.filter((k) => chosen.includes(k)),
		period: row?.profileStatsPeriod ?? DEFAULT_PROFILE_STATS_PERIOD,
	};
}

/**
 * The stats the owner selected for friends, counted for the selected period the
 * way the app's Stats Overview counts it, so both show the same number. An
 * unselected stat is never computed. Time, speed and streak, and words for a
 * year, stay absent without synced sessions.
 */
export async function profileSelectedStatsFor(
	exec: DbExecutor,
	userId: string,
	selection: ProfileStatSelection,
	options: { timeZone?: string; now?: Date } = {},
): Promise<ProfileSelectedStats> {
	const now = options.now ?? new Date();
	const since = selection.period === "year" ? startOfYear(now, options.timeZone) : null;
	const isInPeriod = (at: Date) => (since === null || at >= since) && at < now;
	const wants = (key: ProfileStatKey) => selection.stats.includes(key);
	const result: ProfileSelectedStats = { period: selection.period };

	const sessions =
		wants("wordsRead") || SESSION_PROFILE_STATS.some(wants)
			? await loadVisibleSessions(exec, userId)
			: [];
	const hasSessions = sessions.length > 0;
	const periodSittings = sessions.filter(
		(s) => s.durationMs >= REAL_SITTING_MS && isInPeriod(s.startedAt),
	);

	if (wants("booksFinished")) {
		const finished = await exec
			.select({ finishedAt: syncBooks.finishedAt })
			.from(syncBooks)
			// A serial chapter is a books row: forty finished chapters are not forty books.
			.where(
				and(visibleBooksOf(userId), isNull(syncBooks.seriesId), isNotNull(syncBooks.finishedAt)),
			);
		result.booksFinished = finished.filter((b) => b.finishedAt && isInPeriod(b.finishedAt)).length;
	}
	if (wants("wordsRead")) {
		if (hasSessions) {
			result.wordsRead = sittingWords(periodSittings);
		} else if (selection.period === "all") {
			result.wordsRead = positionWordsRead(
				await exec
					.select({
						wordCount: syncBooks.wordCount,
						wordPosition: syncBooks.wordPosition,
						positionUnit: syncBooks.positionUnit,
					})
					.from(syncBooks)
					.where(visibleBooksOf(userId)),
			);
		}
	}
	if (!hasSessions) return result;
	if (wants("readingTime")) result.readingTimeMs = sittingMs(periodSittings);
	if (wants("readingSpeed")) {
		const model = await speedModelOf(exec, userId, sessions, now);
		const wpm = measuredReadingSpeed(model);
		if (wpm !== null) result.readingSpeedWpm = wpm;
		const speeds = profileSpeeds(model);
		if (Object.keys(speeds).length > 0) result.speeds = speeds;
	}
	if (wants("currentStreak")) {
		result.currentStreakDays = streakOf(sessions, options.timeZone, now).current;
	}
	return result;
}

/**
 * The owner's milestones as their profile shows them, from the same visible
 * books and their sessions the stats use, so a hidden book earns nothing here.
 */
export async function profileMilestonesFor(
	exec: DbExecutor,
	userId: string,
	options: { timeZone?: string } = {},
): Promise<Milestones> {
	const visible = visibleBooksOf(userId);
	const [books, sessions] = await Promise.all([
		exec
			.select({
				wordCount: syncBooks.wordCount,
				wordPosition: syncBooks.wordPosition,
				status: syncBooks.status,
				finishedAt: syncBooks.finishedAt,
				firstSittingAt: syncBooks.firstSittingAt,
				positionUnit: syncBooks.positionUnit,
			})
			.from(syncBooks)
			// A serial chapter is a books row: counting each one would turn a web novel into dozens of books.
			.where(and(visible, isNull(syncBooks.seriesId))),
		exec
			.select({
				mode: syncReadingSessions.mode,
				wordsRead: syncReadingSessions.wordsRead,
				durationMs: syncReadingSessions.durationMs,
				startedAt: syncReadingSessions.startedAt,
			})
			.from(syncReadingSessions)
			.innerJoin(
				syncBooks,
				and(
					eq(syncBooks.userId, syncReadingSessions.userId),
					eq(syncBooks.bookId, syncReadingSessions.bookId),
				),
			)
			.where(
				and(
					eq(syncReadingSessions.userId, userId),
					eq(syncReadingSessions.deleted, false),
					visible,
				),
			),
	]);
	const finishedAt = books
		.filter(
			(b) =>
				b.finishedAt &&
				bookStatus({
					wordCount: b.wordCount ?? 0,
					wordPosition: b.wordPosition,
					positionUnit: b.positionUnit,
					status: b.status,
					finishedAt: b.finishedAt,
					firstSittingAt: b.firstSittingAt,
				}) === "finished",
		)
		.map((b) => b.finishedAt?.getTime() ?? 0);
	return deriveMilestones({
		sessions: sessions
			.filter((s) => s.durationMs >= REAL_SITTING_MS)
			.map((s) => ({ ...s, startedAt: s.startedAt.getTime() })),
		finishedAt,
		dayKeysOf: (at) => readingDaysOf(new Date(at), options.timeZone),
	});
}
