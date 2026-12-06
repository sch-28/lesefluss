import { useCallback, useEffect, useRef, useState } from "react";

const SCROLL_CONTAINER = '[data-scroll-restoration-id="app-scroll"]';

export type InViewLoad<T> = { status: "done"; value: T } | { status: "failed" };

type Load<T> = (signal: AbortSignal) => Promise<T>;

function withTimeout<T>(load: Load<T>, signal: AbortSignal, timeoutMs?: number): Promise<T> {
	const own = new AbortController();
	const timer =
		timeoutMs === undefined
			? undefined
			: setTimeout(() => own.abort(new Error("timed out")), timeoutMs);
	signal.addEventListener("abort", () => own.abort(signal.reason), { once: true });
	return new Promise<T>((resolve, reject) => {
		own.signal.addEventListener("abort", () => reject(own.signal.reason), { once: true });
		load(own.signal).then(resolve, reject);
	}).finally(() => clearTimeout(timer));
}

/**
 * Per-row data loaded only once its row comes into view, `concurrency` at a
 * time, each key once. A row that scrolls away before its turn is dropped
 * from the queue until it comes back. Unmounting aborts what runs. A load past
 * `timeoutMs` fails and frees its slot, so one stuck row never stalls the rows after it.
 */
export function useInViewLoads<T>(concurrency: number, timeoutMs?: number) {
	const [results, setResults] = useState<ReadonlyMap<string, InViewLoad<T>>>(new Map());
	const loads = useRef(new Map<string, Load<T>>());
	const refs = useRef(new Map<string, (el: Element | null) => void>());
	const keyOf = useRef(new WeakMap<Element, string>());
	const elements = useRef(new Set<Element>());
	const queue = useRef(new Set<string>());
	const started = useRef(new Set<string>());
	const running = useRef(0);
	const controller = useRef(new AbortController());
	const observer = useRef<IntersectionObserver | null>(null);

	const restart = () => {
		controller.current.abort();
		controller.current = new AbortController();
		queue.current.clear();
		started.current.clear();
		running.current = 0;
	};

	const pump = useCallback(() => {
		const signal = controller.current.signal;
		for (const key of queue.current) {
			if (running.current >= concurrency) return;
			queue.current.delete(key);
			const load = loads.current.get(key);
			if (!load || started.current.has(key)) continue;
			started.current.add(key);
			running.current += 1;
			withTimeout(load, signal, timeoutMs)
				.then(
					(value): InViewLoad<T> => ({ status: "done", value }),
					(): InViewLoad<T> => ({ status: "failed" }),
				)
				.then((result) => {
					if (signal.aborted) return;
					running.current -= 1;
					setResults((prev) => new Map(prev).set(key, result));
					pump();
				});
		}
	}, [concurrency, timeoutMs]);

	const want = useCallback(
		(key: string, visible: boolean) => {
			if (started.current.has(key)) return;
			if (visible) queue.current.add(key);
			else queue.current.delete(key);
			pump();
		},
		[pump],
	);

	// Made at the first row's ref, which React attaches before any effect runs.
	const observerOf = useCallback((): IntersectionObserver | null => {
		if (typeof IntersectionObserver === "undefined") return null;
		observer.current ??= new IntersectionObserver(
			(entries) => {
				for (const entry of entries) {
					const key = keyOf.current.get(entry.target);
					if (key !== undefined) want(key, entry.isIntersecting);
				}
			},
			{ root: document.querySelector(SCROLL_CONTAINER), rootMargin: "200px 0px" },
		);
		return observer.current;
	}, [want]);

	// A remount (StrictMode) after the cleanup below queues the rows still shown again.
	// biome-ignore lint/correctness/useExhaustiveDependencies: restart only touches refs
	useEffect(() => {
		if (controller.current.signal.aborted) {
			restart();
			const io = observerOf();
			for (const el of elements.current) {
				const key = keyOf.current.get(el);
				if (io) io.observe(el);
				else if (key !== undefined) want(key, true);
			}
		}
		return () => {
			controller.current.abort();
			observer.current?.disconnect();
			observer.current = null;
		};
	}, [observerOf, want]);

	/** The ref for a row whose data `load` reads; the last `load` given for a key is the one run. */
	const observe = (key: string, load: Load<T>) => {
		loads.current.set(key, load);
		let ref = refs.current.get(key);
		if (!ref) {
			let observed: Element | null = null;
			ref = (el) => {
				if (observed) {
					observer.current?.unobserve(observed);
					elements.current.delete(observed);
				}
				observed = el;
				if (!el) {
					queue.current.delete(key);
					return;
				}
				keyOf.current.set(el, key);
				elements.current.add(el);
				const io = observerOf();
				if (io) io.observe(el);
				else want(key, true);
			};
			refs.current.set(key, ref);
		}
		return ref;
	};

	return { observe, get: (key: string) => results.get(key) };
}
