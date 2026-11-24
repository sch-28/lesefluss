import { afterEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "../../test/render";
import type { ReaderSession } from "../shell/reader-session";

type DeviceListener = (bookId: string, word: number, rev: number) => void;

const sync = vi.hoisted(() => ({
	listeners: new Set<(bookId: string, word: number, rev: number) => void>(),
	pushPosition: vi.fn(() => Promise.resolve()),
}));

vi.mock("@/contexts/book-sync-context", () => ({
	useBookSync: () => ({
		pushPosition: sync.pushPosition,
		onDevicePositionUpdate: (cb: DeviceListener) => {
			sync.listeners.add(cb);
			return () => sync.listeners.delete(cb);
		},
	}),
}));

const { usePairedDevice } = await import("../shell/use-paired-device");

function Probe({ session }: { session: ReaderSession }) {
	usePairedDevice(session, "book-a");
	return null;
}

function fakeSession() {
	const listeners = new Set<(word: number) => void>();
	const followDevice = vi.fn();
	const session = {
		followDevice,
		onWritten: (listener: (word: number) => void) => {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
	} as unknown as ReaderSession;
	const written = (word: number) => {
		for (const listener of listeners) listener(word);
	};
	return { session, followDevice, written };
}

const notify = (bookId: string, word: number, rev: number) => {
	for (const cb of sync.listeners) cb(bookId, word, rev);
};

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	sync.listeners.clear();
	vi.clearAllMocks();
});

describe("the paired BLE device on the new reader", () => {
	it("I16, N17: a device move for this book reaches the session, one for another book does not, and leaving stops both", async () => {
		const { session, followDevice } = fakeSession();
		view = await render(<Probe session={session} />);
		notify("book-b", 40, 7);
		notify("book-a", 120, 9);
		expect(followDevice.mock.calls).toEqual([[120, 9]]);
		view.unmount();
		view = undefined;
		expect(sync.listeners.size).toBe(0);
		notify("book-a", 130, 10);
		expect(followDevice).toHaveBeenCalledTimes(1);
	});

	it("N17: a landed save goes to the device for this book, and no longer after leaving", async () => {
		const { session, written } = fakeSession();
		view = await render(<Probe session={session} />);
		written(300);
		expect(sync.pushPosition.mock.calls).toEqual([["book-a", 300]]);
		view.unmount();
		view = undefined;
		written(310);
		expect(sync.pushPosition).toHaveBeenCalledTimes(1);
	});
});
