// Shared IntersectionObserver + bounded concurrency scheduler for grid thumbnails.
// Prevents firing 100+ simultaneous /api/files/:id/thumb requests when fast-scrolling
// through large photo/video libraries, and cancels queued items that scroll out of view.

const MAX_CONCURRENT = 6;
const MAX_CACHE_ENTRIES = 2000;

interface QueueEntry {
	el: Element;
	url: string;
	start: () => void;
	active: boolean;
	queued: boolean;
}

const loadedUrls = new Set<string>();
const failedUrls = new Set<string>();

const entriesByEl = new WeakMap<Element, QueueEntry>();
const pendingQueue: QueueEntry[] = [];
let activeCount = 0;
let sharedObserver: IntersectionObserver | null = null;

function trimSet(set: Set<string>) {
	if (set.size <= MAX_CACHE_ENTRIES) return;
	const excess = set.size - MAX_CACHE_ENTRIES;
	let removed = 0;
	for (const key of set) {
		set.delete(key);
		removed++;
		if (removed >= excess) break;
	}
}

function pumpQueue() {
	while (activeCount < MAX_CONCURRENT && pendingQueue.length > 0) {
		// FIFO for smooth top-to-bottom fill of currently visible rows
		const next = pendingQueue.shift();
		if (!next) break;
		next.queued = false;
		if (next.active) continue;
		next.active = true;
		activeCount++;
		next.start();
	}
}

function getObserver(): IntersectionObserver | null {
	if (typeof window === 'undefined' || typeof IntersectionObserver === 'undefined') {
		return null;
	}
	if (!sharedObserver) {
		sharedObserver = new IntersectionObserver(
			(intersections) => {
				for (const item of intersections) {
					const entry = entriesByEl.get(item.target);
					if (!entry) continue;

					if (item.isIntersecting) {
						if (!entry.active && !entry.queued) {
							entry.queued = true;
							pendingQueue.push(entry);
						}
					} else if (entry.queued && !entry.active) {
						// Scrolled out of view before its turn — drop from queue so we don't waste bandwidth/CPU
						entry.queued = false;
						const idx = pendingQueue.indexOf(entry);
						if (idx !== -1) pendingQueue.splice(idx, 1);
					}
				}
				pumpQueue();
			},
			{
				rootMargin: '250px 0px',
				threshold: 0.01
			}
		);
	}
	return sharedObserver;
}

export function isThumbLoaded(url: string): boolean {
	return loadedUrls.has(url);
}

export function isThumbFailed(url: string): boolean {
	return failedUrls.has(url);
}

export function markThumbLoaded(url: string): void {
	loadedUrls.add(url);
	failedUrls.delete(url);
	trimSet(loadedUrls);
}

export function markThumbFailed(url: string): void {
	failedUrls.add(url);
	trimSet(failedUrls);
}

export function observeThumb(el: Element, url: string, start: () => void): () => void {
	const entry: QueueEntry = {
		el,
		url,
		start,
		active: false,
		queued: false
	};
	entriesByEl.set(el, entry);

	const observer = getObserver();
	if (observer) {
		observer.observe(el);
	} else {
		// Fallback when IntersectionObserver is unavailable
		entry.queued = true;
		pendingQueue.push(entry);
		pumpQueue();
	}

	let finished = false;
	return () => {
		if (finished) return;
		finished = true;
		observer?.unobserve(el);
		entriesByEl.delete(el);
		if (entry.queued) {
			entry.queued = false;
			const idx = pendingQueue.indexOf(entry);
			if (idx !== -1) pendingQueue.splice(idx, 1);
		}
		if (entry.active) {
			entry.active = false;
			activeCount = Math.max(0, activeCount - 1);
			pumpQueue();
		}
	};
}

export function releaseThumbSlot(el: Element): void {
	const entry = entriesByEl.get(el);
	if (!entry) return;
	sharedObserver?.unobserve(el);
	if (entry.queued) {
		entry.queued = false;
		const idx = pendingQueue.indexOf(entry);
		if (idx !== -1) pendingQueue.splice(idx, 1);
	}
	if (entry.active) {
		entry.active = false;
		activeCount = Math.max(0, activeCount - 1);
		pumpQueue();
	}
}

export function clearPendingThumbs(): void {
	for (const entry of pendingQueue) {
		entry.queued = false;
	}
	pendingQueue.length = 0;
}
