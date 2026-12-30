import type { SaveSource } from "../../../test-hooks/reader";
import type { UserNavigateSource } from "./types";

type NavigateListener = (word: number, source: UserNavigateSource) => void;

const IS_USER_INTENT: { [S in SaveSource]: S extends UserNavigateSource ? true : false } = {
	settle: true,
	jump: true,
	"word-tap": true,
	scrub: true,
	browse: true,
	rsvp: true,
	"rsvp-exit": true,
	"read-aloud": true,
	recovered: false,
	"kept-local": false,
	adopted: false,
	unmount: false,
	pagehide: false,
	"foreign-scroll": true,
	"auto-scroll": true,
};

function isUserNavigateSource(source: SaveSource): source is UserNavigateSource {
	return IS_USER_INTENT[source];
}

export type NavigateEmitter = {
	subscribe(cb: NavigateListener): () => void;
	emit(word: number, source: SaveSource): void;
};

export function createNavigateEmitter(): NavigateEmitter {
	const listeners = new Set<NavigateListener>();
	return {
		subscribe(cb) {
			listeners.add(cb);
			return () => {
				listeners.delete(cb);
			};
		},
		emit(word, source) {
			if (!isUserNavigateSource(source)) return;
			for (const cb of [...listeners]) {
				// A listener runs inside the save path, which must never fail.
				try {
					cb(word, source);
				} catch (err) {
					console.error("[reader-api] onUserNavigate listener threw", err);
				}
			}
		},
	};
}
