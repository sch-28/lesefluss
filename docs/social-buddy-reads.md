# Buddy reads

Read one book together and see where everyone is. Built on book sharing (`social-sharing.md`):
a buddy read is bound to a content origin, so every member reads the same word stream and word
positions compare exactly (ADR-0002, ADR-0004). A page book (comic, PDF) is the exception: its
members read the same file, matched by `source_sha256`, and compare page positions
(`page * 1000 + permille`) as they are.

## Tables (`apps/web/drizzle/0027_buddy_reads.sql`)

- `buddy_read`: origin pair (no FK), `host_id` (FK set null), title and author snapshot, status
  `in_progress` | `finished`, `target_date`, `created_at`, `finished_at`.
- `buddy_read_member`: PK `(buddy_read_id, user_id)`, the linked `book_id`, state `active` |
  `left` | `removed`, `joined_at`, `left_at`, `finish_armed`, `finished_at`. Rows cascade with the
  read and with the user.
- `buddy_read_invite`: inviter, invitee, status `pending` | `accepted` | `declined` | `cancelled`;
  one pending invite per read and invitee (partial unique index).

No client table: the app holds buddy-read state in TanStack Query under the `social` key prefix,
so sign-out clears it.

## Server (`apps/web/src/lib/social/`)

- `buddy-read-eligibility.ts`: `sharesActiveBuddyRead` (both active with a live linked
  `sync_books` row, neither banned), which gates friend requests and blocks between non-friends.
  `loadState` in `buddy-reads.ts` applies the same current-member rule to participant lists.
- `buddy-reads.ts`: every write locks the read row (`FOR UPDATE`) and first runs `settle`, which
  marks members whose book is gone as left, records finishes and their inbox items, finishes the
  read when every member has, derives the host (stored host while a non-banned current member,
  else the earliest-joined one) and deletes a read with no member left. After an origin takedown
  every copy is tombstoned; members then stay active and see only `originUnavailable`.
- Invites: host only, read in progress, host not suspended, each invitee an accepted friend who
  is not a member. Members plus seat-holding invites (pending, under 30 days, inviter still a
  member) stay at or below 8. `isInviteVoid` is the single voiding rule used by accept and the
  inbox. `buddy-read-hooks.ts` cancels pending invites on unfriend and block.
- Join: a live copy of the origin in the joiner's library is linked; in a page read, else the
  joiner's own newest live page book with the same `source_sha256` (no copy). Otherwise the inviter
  must not be suspended and the copy comes from the host's row, else any member's still-shareable
  row (`copyBookForUser`, `via: "buddy_read"`). A page copy is made only from a member whose book
  is the read's origin while the owner shares its synced file or its storage place
  (`pageCopySourceOf`); without either the join fails with `needs_same_file`. `finish_armed`
  starts true unless the linked book is already finished (its stored `finished_at`), so only a
  finish after joining counts. A `finished_at` from after joining finishes a member, armed or
  not. For a book finished before joining (a re-read, which keeps its finish) the end is its
  position by the old rule (`isLegacyFinishedPosition`), and it counts once armed: a re-reader is
  armed when a push shows them away from the end, so they never have to mark the book not
  finished. A re-read done between two pushes (offline, or faster than the push debounce) shows
  the server no position away from the end; such a re-reader finishes only by Mark as not
  finished and then Mark as finished (an accepted limit).
- Page files (`page-book-copy.ts`): a synced original is its owner's. A buddy-read copy may
  download it (`originalReadableByCopy`) only while its holder is an active member with that copy
  in a read on that origin, neither side blocks the other, the owner still keeps a live book of
  the file (the origin, or the book a Keep one merged it into), none of the owner's books of the
  file is taken down, and the owner is neither banned nor restricted from sharing. A copy never
  stores the file in its own account. A member's Keep one merge moves the membership to the kept
  book (`recordMergedInto` in `sync-book-upsert.ts`).
- Storage copies: a page copy of an origin whose owner's kept book has a storage place
  (`source_connector_id`, `source_path`). The copy row stores no place: a push never writes one
  on a row the user does not originate. Each pull resolves it from the owner's kept book under the
  same sharing rules as the file, plus no block either way (`storageCopyPlaces`), and sends
  `sourceConnectorId`, `sourcePath`, `sourceOwnerId` (whose connection the place belongs to) and
  `sourceConnectorLabel` (the owner's live connection label while the holder is an active member
  of a read on that origin with the copy, else null; never the connection's address).
  Such a copy needs the `storage-copies` capability: an older app gets `update_required` on
  accept and the copy withheld from its pull.
- Reads: `listBuddyReads`, `getBuddyRead` (participants filtered by ban and blocks toward the
  viewer, relationship per participant, `approximate` when word counts differ, pending invites for
  the host), `getBuddyReadProgress` (read-only marker payload, other members only).
- `settleBuddyReads(userId, bookIds)` runs after the sync push transaction commits, best effort,
  and only for memberships that have not finished yet.
- `purgeCloudData` calls `endBuddyReadsOf`: without books the user no longer counts, and a read
  left empty is deleted at once. Account deletion (account page and admin, both through
  `deleteUserAccount`; better-auth's own delete routes are disabled) goes through it too; FK
  cascades remove the rows.

Routes: `POST /api/social/buddy-read`, `buddy-read-invite`, `buddy-read-invite-cancel`,
`buddy-read-invite-respond`, `buddy-read-leave`, `buddy-read-remove-member`,
`buddy-read-target-date`; `GET buddy-reads`, `buddy-read-detail?id`, `buddy-read-progress?id`.

## App (`apps/capacitor/src`)

- `services/social/buddy-reads.ts`: queries and mutations. Progress polls every 60 s only while
  the app is in the foreground and online; it never refetches on mount inside that window.
- Book detail: "Start buddy read" (a sign-in explanation when signed out) and a card for the read
  whose `originKey` matches the book, or whose member book is this book (a same-file page book).
- `pages/social/buddy-reads.tsx`, `buddy-read.tsx`: list and detail. The viewer's own row uses the
  local position; chapter titles come from the viewer's own chapters.
- Inbox: invite rows with the visibility statement, Join and Decline; join triggers a sync so a
  delivered copy appears at once.
- Reader: `buddy-read-markers.tsx` renders dots above the progress track in every mode. A marker
  stops pointer events so a tap shows who is there without scrubbing.

## Discussion (TASK-171.9)

- Tables (`0028_buddy_read_discussion.sql`): `buddy_read_comment` (anchor kind `range` | `chapter`,
  replies copy the parent's anchor, author set null on account deletion), `buddy_read_shared_highlight`
  (a reference to the author's `sync_highlights` row; `shared_individually` false for rows made by
  share-all; `removed_at` for takedowns), `buddy_read_reaction` (one target, unique per target, user
  and emoji). Membership gains `furthest_word`, `share_all_highlights`, `show_everything`.
- Gate (`discussion-gate.ts`): `refreshFurthestWord` raises `furthest_word` from the synced position
  and the furthest session, never lowers it. `isUnlockedFor` opens any item once its start is within
  `UNLOCK_LOOKAHEAD_WORDS` (about a screen) of that position, since a saved position is the top of the
  screen; own items and show-everything skip it. `getDiscussion` also returns `nextUnlockWord`, where the
  nearest hidden item unlocks; the reader pushes and refetches once a save reaches it
  (`useRefetchDiscussionAsYouRead`) instead of waiting for the 60s poll. `isVisibleToViewer` is
  the single-item form (membership, block, gate) for reports and later push previews.
- `buddy-read-discussion.ts`: post, reply, edit, delete (placeholder when replies exist), share and
  unshare highlights (server needs the pushed highlight with text), share-all materialised lazily on
  read, reactions, `getDiscussion` (blocked or banned people dropped before counting `hiddenAhead`,
  shared highlights of current members only), reply and reaction inbox items collapsed per item, and
  `purgeDiscussionOf` for account deletion.
- Moderation: targets `buddy_read_comment` and `buddy_read_highlight` (reporter must be a member who
  can see the item), actions `remove_comment` and `remove_highlight_share`.
- App: discussion screen (`/tabs/social/buddy-read-discussion/$id`), paragraph markers in scroll and
  page mode, ticks under the progress bar in every mode, a thread sheet, "Comment" in the selection
  toolbar and "Share to the buddy read" in the highlight modal. The discussion polls every 60 s while
  the reader is in the foreground and online.

## Page comments (LESE-268.10)

- A page book's discussion pins a comment to a spot on a page: anchor `{kind: "page", page, x, y}`
  with x and y in 0..1 of the unturned page, so a member who turned her copy sees it on the same
  spot. Stored without a migration: `anchor_kind` `page`, `start_word` = `end_word` = `page * 1000`,
  x and y in 1/10000ths in `start_char_in_word` / `end_char_in_word`. The page must be one of the
  book's pages; page anchors skip revision translation. Replies copy the spot.
- Gate in pages: a page comment unlocks at its own page, with no lookahead. A double page counts as
  both its pages: the reader sends `through=<last shown page>` with the GET, heeded only for a page
  book and clamped to one page past the synced position (never past it from the member's own
  `furthest_word`, so repeated asks cannot walk forward); what it unlocks is kept in `furthest_word`.
- A comment on an unreached page is never sent; the answer carries `hiddenAhead` and `ahead` (the
  members ahead, with their furthest position), which the reader shows as a card: "N comments on
  later pages", then "Anna is on page 18. Comments show on each page once you reach it."
- Capability `page-comments:v1`: an app without it is sent no page comment at all, not even in
  `hiddenAhead`, so an older build never shows one as a text comment.
- App: a Comment button in the page reader's header arms the next tap on a page as the spot ("Tap a
  spot on the page to comment · Cancel", Escape cancels); while armed, each page also offers a
  "Comment on the middle of page N" button for the keyboard and screen readers. Pins are buttons
  over the page in fractions, so they stay on their spot under zoom, double page, rtl and the
  webtoon strip, and take a tap as page links do; outside the mode no input changes. The thread and
  the composer are the reader's discussion sheets; the Discussion screen groups pins by page.
- Left out on page books: highlights and reactions (the server refuses a reaction on a page comment).

## Collection reads (LESE-268.11)

Two friends read a shared list (`social-sharing.md`, Collection shares) together, place by place.

- State on the share row: `read_together_by` asks, `read_together_at` is set when the other agrees
  (`setCollectionRead`: `invite`, `join`, `leave`). Only an open share counts (`isOpen`: accepted,
  friends, no block, neither side restricted from sharing); every other case answers `not_found`.
  The two read the version the friend applied, never one they have not taken in.
- Each place is read in a plain per-book buddy read, tied to the list by
  `social_collection_read_entry` (share, buddy read, the place's match key, who started it), so a
  re-share that moves a place keeps its read. `startCollectionReadEntry` joins or re-asks for a
  running read of the place, else starts one with the caller's own book of that match key and
  invites the other. It never waits for the other and holds nobody back.
- The track (`getCollectionRead`, `collectionReadTrack` in core): each side's state per place
  (`missing`, `unread`, `reading`, `finished`), the furthest place both finished, the next place
  either has, and the places neither has (skipped). A place's buddy read decides its state: finished
  once the member finished that read (all of it once the read finished), so a book read in a copy
  counts. Without one, an own book counts as finished only from a finish stored since the two began
  the list (`read_together_at`).
- Ends: leaving the list read, the friend leaving the shared list, a revoke, unfriending, a block,
  a takedown of the share (`closeCollectionRead`) or a moderation suspension of either member's
  sharing (`closeCollectionReadsOf`; lifting it does not bring the read back). Pending invites
  between the two are cancelled; a leaver also leaves the places' reads they did not start; reads
  they started stay as plain buddy reads, and without a leaver every place's read stays.
- A book finished before the list read began: its place is not finished on the track, so a list
  both read before starts again at its first place, and the place's buddy read takes it like any
  finished book (see Join: a re-read finishes it, no unmarking). Re-read alone, outside the place's
  buddy read, it stays unfinished on the track: its stored finish predates the list read (an
  accepted limit).
