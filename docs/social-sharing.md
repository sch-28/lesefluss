# Book sharing

One friend, one book, one copy. Decided in ADR-0004; the copy exists so that buddy reading
(TASK-171.8) compares positions in identical word streams.

## Content origin

Every `sync_books` row carries `origin_user_id` / `origin_book_id`. An upload is its own origin;
a copy inherits the source's, so a copy of a copy still points at the first uploader's row. Rules:

- Set on insert only, by the server: `bookInsertValues(userId, book, origin?)` uses the row's
  copy record when there is one (`sync_book_copy`, loaded once per push in `routes/api/sync.ts`)
  and the row's own ids otherwise. Neither upsert set mentions the columns, so a push can never
  move an origin. `article-import.ts` sets own ids.
- `sync_book_copy` is server-only and untouched by Clear cloud data, which is what lets a copy
  that is pushed back after a purge keep its origin.
- Pull adds `originKey` (`lib/origin.ts`: HMAC-SHA256 of the pair with `ORIGIN_KEY_SECRET`, or a
  key derived from `BETTER_AUTH_SECRET`). The app stores it in `books.origin_key`, writes it
  outside the revision gate, and never pushes it.
- The partial unique index `(user_id, origin_user_id, origin_book_id) WHERE NOT deleted` is what
  makes duplicate linking race-safe.

## Copying (`lib/social/copy-book.ts`)

`copyBookForUser(tx, { sourceUserId, sourceBookId, recipientId, via })`: links to the recipient's
live row with the same origin when there is one; otherwise `INSERT … SELECT` from the source row
(content, cover, chapters, link ranges, title, author, description, language, source, catalog id,
size, word count; position 0; `added_at`, `updated_at`, `metadata_updated_at` = now) with a fresh
8-hex id and one retry on a PK collision, inside a savepoint so a unique violation from a racing
copy can be turned into a link. Writes the copy record. Throws `unavailable` when the source is
gone, has no content or is a series chapter. Shares stay text-only; with `via: "buddy_read"` a page
book is copied too (page count, `source_sha256`, format and page options, no content), and only
while its owner's file is shared (`social-buddy-reads.md`).

## Shares (`lib/social/shares.ts`)

- `createShare`: purge of the sender's old records, friendship (`areFriends`), suspension,
  shareable source and origin not taken down, no pending or declined-unexpired share for the same
  recipient and origin, fewer than 20 shares in 24 h (Postgres count), consent
  (`social_share_consent`, `confirmRights` needed once). Inbox item `share_received`.
- `respondToShare`: decline is silent (item marked read); accept re-checks friendship, suspension
  and takedown, copies, marks the share accepted with `copy_book_id`, sends `share_accepted`.
- `revokeShare` (sender, pending only) deletes the recipient's item. `share-hooks.ts` revokes
  pending shares on unfriend and block.
- `share-items.ts` computes the inbox subject per item: `pending` only while the source is live,
  the sender not suspended, the origin not taken down and the two still friends; every other case
  is `unavailable`, with no reason. The book card comes from the snapshot on the share row; the
  cover from the live source through the signed cover URL.
- Routes: `POST /api/social/share`, `share-revoke`, `share-respond`, `GET shares-for-book`.

## Takedown scopes (`lib/moderation/takedown-shares.ts`)

A shared-book notice can be actioned as `copy` (the reported row) or `origin` (every other live
row with the same origin, found through the origin columns, skipping the origin row itself). Both
write `social_takedown` rows carrying the origin, so `isOriginTakenDown` refuses future shares,
revoke pending shares of the removed content and give every other affected owner a neutral
`share_removed` item. In-app reports of a shared book go through the share id and require that
the reporter received that share.

## Collection shares (`lib/social/collection-shares.ts`)

An ordered collection goes to a friend as a list, never as files: per place a title, a number and a match key, in order, plus the collection's name. No file, no picture (not the collection's, not a cover), no storage or connector locator, no file name.

- **Match key.** The sender's device sends each place's file hash; the server never stores it. It mints a random 32-byte key per share row and stores only `HMAC-SHA256(key, hash)` per place (`collectionShareMatcher` in core). The key is in `social_collection_share.match_key`; the only API that returns it is `GET /api/social/collection-share?id=` for the recipient. The sender never gets it back. The recipient's device runs the same digest over its own books' `source_sha256` and links the ones that match. Two shares of one file have unrelated digests, so shares cannot be joined on them, nor a share with any other table.
- **Snapshot.** A share is immutable until the sender shares the same collection with the same friend again: that replaces the stored list and bumps `version`. The friend's copy changes only on "Apply update" (`applied_version` trails `version`).
- **The friend's copy** is a normal ordered collection on their account: a matched place is a membership of their own book, the rest are missing entries without a hash. The server keeps only the copy's collection id, to remove it on a takedown.
- **Refused** like a book share: no consent on record (`social_share_consent`), not friends, a block either way, sharing suspended, the daily cap. Bounds: `COLLECTION_SHARE_ENTRIES_MAX` places, the sync limits for name and title.
- **Ends.** The sender revokes; unfriending or a block ends it (`collection-share-hooks.ts`); a `shared_collection` notice decided with `take_down_collection` takes down every share of that collection by that sender, clears the stored lists and keys, and tombstones each friend's copy in the sync tables, also of a share the sender stopped before the decision and of earlier rounds (`former_copy_ids`). A taken-down share cannot be applied or shared again.
- **The takedown record has no foreign keys.** `social_collection_takedown` (sender, collection) is what bars sharing again; it outlives the share rows, which go with either account. The notice snapshot keeps the collection id, so a takedown still reaches the other friends when the reporter's share row is gone.
- **Leaving.** When the friend deletes the copy, the app answers the share with `leave` the next time it lists its shares: the share is kept like a decline, updates stop, and the sender is not told.
- **An update writes into the copy's entry rows** instead of adding new ones: tombstoned entries count against the library's entry cap for good.
- **A decline stays the friend's secret.** The sender sees a declined share as unanswered; sharing it again within the share TTL answers like an update and does not ask the friend again.
