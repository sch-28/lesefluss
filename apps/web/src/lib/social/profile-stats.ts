import {
	bookStatus,
	computeSpeedModel,
	deriveMilestones,
	hasWords,
	MIN_MODEL_ACTIVE_MS,
	type Milestones,
	type ProfileSpeeds,
	type ProfileStats,
	REAL_SITTING_MS,
	readingDayKeys,
	SPEED_WINDOWS,
	type SpeedModel,
	type SpeedWindow,
	sittingMinutes,
	streakFromDays,
} from "@lesefluss/core";
import { and, eq, isNull } from "drizzle-orm";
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
	const visible = and(
		eq(syncBooks.userId, userId),
		eq(syncBooks.deleted, false),
		eq(syncBooks.hideFromProfile, false),
	);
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
		.where(visible);

	let booksFinishedThisYear = 0;
	let wordsRead = 0;
	for (const b of books) {
		const wordCount = b.wordCount ?? 0;
		// A page book's position counts pages, never words read.
		if (hasWords(b)) {
			wordsRead += Math.min(b.wordPosition, wordCount > 0 ? wordCount : b.wordPosition);
		}
		const isFinished =
			bookStatus({
				wordCount,
				wordPosition: b.wordPosition,
				positionUnit: b.positionUnit,
				status: b.status,
				finishedAt: b.finishedAt,
				firstSittingAt: b.firstSittingAt,
			}) === "finished";
		if (isFinished && b.finishedAt && b.finishedAt >= yearStart) booksFinishedThisYear++;
	}

	const sessions = await exec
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
			and(eq(syncReadingSessions.userId, userId), eq(syncReadingSessions.deleted, false), visible),
		);

	const realSittings = sessions.filter((s) => s.durationMs >= REAL_SITTING_MS);
	const readDays = new Set(
		realSittings.flatMap((s) => readingDaysOf(s.startedAt, options.timeZone)),
	);
	const openDays = readingDaysOf(now, options.timeZone);
	// The owner's own window, so a friend sees the number the owner's chip shows.
	const [owner] = await exec
		.select({ speedWindow: syncSettings.speedWindow })
		.from(syncSettings)
		.where(eq(syncSettings.userId, userId))
		.limit(1);
	// Time on a page book reads no words, so it would only slow the speed down.
	const model = computeSpeedModel(
		sessions.filter(hasWords).map((s) => ({ ...s, startedAt: s.startedAt.getTime() })),
		{ window: ownerWindow(owner?.speedWindow), now: now.getTime() },
	);
	const streak =
		sessions.length > 0
			? streakFromDays(readDays, openDays[openDays.length - 1] ?? "", openDays[0])
			: null;

	return {
		booksFinishedThisYear,
		wordsRead,
		readingTimeMs:
			sessions.length > 0
				? realSittings.reduce((sum, s) => sum + sittingMinutes(s.durationMs) * 60_000, 0)
				: null,
		readingSpeedWpm: model.pace.source === "measured" ? model.pace.wpm : null,
		speeds: profileSpeeds(model),
		currentStreakDays: streak?.current ?? null,
		longestStreakDays: streak?.longest ?? null,
	};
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
	const visible = and(
		eq(syncBooks.userId, userId),
		eq(syncBooks.deleted, false),
		eq(syncBooks.hideFromProfile, false),
	);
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
