import { AddFriendByHandleBodySchema } from "@lesefluss/core";
import { createFileRoute } from "@tanstack/react-router";
import { cors } from "~/lib/cors-middleware";
import { requireAuth } from "~/lib/session-middleware";
import { sendFriendRequestByHandle } from "~/lib/social/friends";
import { FRIEND_REQUEST_LIMIT, socialPost } from "~/lib/social/http";

// Shares the friend-request bucket, so trying handles costs the same as sending requests.
export const Route = createFileRoute("/api/social/friend-request-by-handle")({
	server: {
		middleware: [cors, requireAuth],
		handlers: {
			POST: socialPost({
				limit: FRIEND_REQUEST_LIMIT,
				schema: AddFriendByHandleBodySchema,
				run: (userId, body) => sendFriendRequestByHandle(userId, body.handle),
			}),
		},
	},
});
