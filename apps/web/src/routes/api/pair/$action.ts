import { createFileRoute } from "@tanstack/react-router";
import { cors } from "~/lib/cors-middleware";
import { friendsPairGate } from "~/lib/pairing/gate";
import { handlePairRequest } from "~/lib/pairing/http";
import { getPairingStore } from "~/lib/pairing/store";
import { requireAuth } from "~/lib/session-middleware";

export const Route = createFileRoute("/api/pair/$action")({
	server: {
		middleware: [cors, requireAuth],
		handlers: {
			POST: ({ request, context, params }) =>
				handlePairRequest(
					getPairingStore(),
					friendsPairGate,
					context.user.id,
					params.action,
					request,
				),
		},
	},
});
