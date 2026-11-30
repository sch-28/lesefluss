import { endCollectionSharesBetween } from "./collection-shares";
import { socialHooks } from "./hooks";

// A share exists only between friends, so the friendship's end (by either side,
// by unfriending or by a block) ends it: no offer stays open, no update follows.
socialHooks.onFriendshipRemoved.push(async (tx, a, b) => {
	await endCollectionSharesBetween(tx, a, b, new Date());
});
