<script lang="ts">
	import { tick } from 'svelte';
	import type { MediaTimelineIndex } from '$lib/components/explorer/timeline';

	interface Props {
		timeline: MediaTimelineIndex;
		visibleCount: number;
		scrollContainer: HTMLDivElement | null;
		onEnsureVisible: (minCount: number) => void;
	}

	let { timeline, visibleCount, scrollContainer, onEnsureVisible }: Props = $props();

	let railEl = $state<HTMLDivElement | null>(null);
	let scrollRatio = $state(0);
	let activeLabel = $state('');
	let isScrolling = $state(false);
	let isHoveringRail = $state(false);
	let isDraggingRail = $state(false);
	let pointerRatio = $state(0);
	let pointerLabel = $state('');

	let scrollHideTimer: ReturnType<typeof setTimeout> | null = null;
	let scrollRaf: number | null = null;

	let totalNodes = $derived(
		timeline.allDayGroups.reduce((acc, grp) => acc + grp.items.length, 0)
	);

	function findGroupAtRatio(ratio: number) {
		const groups = timeline.allDayGroups;
		if (groups.length === 0) return null;
		const targetIdx =
			totalNodes <= 1 ? 0 : Math.min(totalNodes - 1, Math.round(ratio * (totalNodes - 1)));
		for (let i = groups.length - 1; i >= 0; i--) {
			if (targetIdx >= groups[i].startIndex) {
				const offset = Math.min(groups[i].items.length - 1, targetIdx - groups[i].startIndex);
				return {
					group: groups[i],
					targetIdx,
					node: groups[i].items[offset]
				};
			}
		}
		return {
			group: groups[0],
			targetIdx: 0,
			node: groups[0].items[0]
		};
	}

	function syncFromScroll() {
		if (!scrollContainer) return;
		if (!isDraggingRail) {
			const maxScroll = Math.max(1, scrollContainer.scrollHeight - scrollContainer.clientHeight);
			scrollRatio = Math.max(0, Math.min(1, scrollContainer.scrollTop / maxScroll));
		}

		const containerTop = scrollContainer.getBoundingClientRect().top;
		const headers = scrollContainer.querySelectorAll<HTMLElement>('[data-timeline-day]');
		let currentLabel = timeline.allDayGroups[0]?.shortMonthLabel || '';
		for (const el of headers) {
			const rect = el.getBoundingClientRect();
			if (rect.top <= containerTop + 96) {
				currentLabel = el.dataset.monthLabel || currentLabel;
			} else {
				break;
			}
		}
		activeLabel = currentLabel;
	}

	$effect(() => {
		const sc = scrollContainer;
		void timeline.allDayGroups.length;
		if (!sc) return;

		syncFromScroll();

		const onScroll = () => {
			if (!isDraggingRail) {
				isScrolling = true;
				if (scrollHideTimer) clearTimeout(scrollHideTimer);
				scrollHideTimer = setTimeout(() => {
					isScrolling = false;
				}, 1300);
			}
			if (scrollRaf !== null) return;
			scrollRaf = requestAnimationFrame(() => {
				scrollRaf = null;
				syncFromScroll();
			});
		};

		sc.addEventListener('scroll', onScroll, { passive: true });
		return () => {
			sc.removeEventListener('scroll', onScroll);
			if (scrollRaf !== null) cancelAnimationFrame(scrollRaf);
			if (scrollHideTimer) clearTimeout(scrollHideTimer);
		};
	});

	async function jumpToRatio(ratio: number) {
		const clamped = Math.max(0, Math.min(1, ratio));
		pointerRatio = clamped;
		scrollRatio = clamped;

		const hit = findGroupAtRatio(clamped);
		if (!hit) return;
		pointerLabel = hit.group.shortMonthLabel;
		activeLabel = hit.group.shortMonthLabel;

		const needed = Math.min(totalNodes, hit.targetIdx + 60);
		if (needed > visibleCount) {
			onEnsureVisible(needed);
			await tick();
		}

		if (!scrollContainer) return;

		// Continuous proportional scroll when all items are mounted (handles single-day and multi-day libraries smoothly)
		if (visibleCount >= totalNodes) {
			const maxScroll = Math.max(0, scrollContainer.scrollHeight - scrollContainer.clientHeight);
			scrollContainer.scrollTop = clamped * maxScroll;
			return;
		}

		// When still progressively windowed, scroll directly to the target item's tile
		const targetTile = hit.node
			? scrollContainer.querySelector<HTMLElement>(`[data-node-id="${hit.node.id}"]`)
			: null;
		if (targetTile) {
			const containerRect = scrollContainer.getBoundingClientRect();
			const tileRect = targetTile.getBoundingClientRect();
			const targetViewportOffset = clamped * Math.max(0, containerRect.height - tileRect.height);
			const nextTop =
				scrollContainer.scrollTop + (tileRect.top - containerRect.top) - targetViewportOffset;
			scrollContainer.scrollTop = Math.max(0, nextTop);
		} else {
			const maxScroll = Math.max(0, scrollContainer.scrollHeight - scrollContainer.clientHeight);
			scrollContainer.scrollTop = clamped * maxScroll;
		}
	}

	function ratioFromClientY(clientY: number): number {
		if (!railEl) return 0;
		const rect = railEl.getBoundingClientRect();
		if (rect.height <= 0) return 0;
		return Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
	}

	function onRailPointerDown(e: PointerEvent) {
		if (!railEl) return;
		e.preventDefault();
		e.stopPropagation();
		isDraggingRail = true;
		railEl.setPointerCapture(e.pointerId);
		void jumpToRatio(ratioFromClientY(e.clientY));
	}

	function onRailPointerMove(e: PointerEvent) {
		const r = ratioFromClientY(e.clientY);
		pointerRatio = r;
		const hit = findGroupAtRatio(r);
		if (hit) pointerLabel = hit.group.shortMonthLabel;
		if (isDraggingRail) {
			e.preventDefault();
			void jumpToRatio(r);
		}
	}

	function onRailPointerUp(e: PointerEvent) {
		if (!isDraggingRail) return;
		isDraggingRail = false;
		if (railEl?.hasPointerCapture(e.pointerId)) {
			railEl.releasePointerCapture(e.pointerId);
		}
	}

	let displayRatio = $derived(isDraggingRail || isHoveringRail ? pointerRatio : scrollRatio);
	let displayLabel = $derived(
		isDraggingRail || isHoveringRail
			? pointerLabel || activeLabel
			: activeLabel || timeline.allDayGroups[0]?.shortMonthLabel || ''
	);
	let showFloatingPill = $derived(
		Boolean(displayLabel) && (isScrolling || isHoveringRail || isDraggingRail)
	);
</script>

{#if timeline.scrubberStops.length > 0}
	<!-- Desktop Interactive Google Photos Timeline Rail -->
	<div
		bind:this={railEl}
		onpointerenter={(e) => {
			isHoveringRail = true;
			const r = ratioFromClientY(e.clientY);
			pointerRatio = r;
			const hit = findGroupAtRatio(r);
			if (hit) pointerLabel = hit.group.shortMonthLabel;
		}}
		onpointerleave={() => {
			if (!isDraggingRail) isHoveringRail = false;
		}}
		onpointerdown={onRailPointerDown}
		onpointermove={onRailPointerMove}
		onpointerup={onRailPointerUp}
		onpointercancel={onRailPointerUp}
		role="slider"
		tabindex="-1"
		aria-label="Linha do tempo por data"
		aria-valuemin={0}
		aria-valuemax={100}
		aria-valuenow={Math.round(displayRatio * 100)}
		aria-valuetext={displayLabel}
		class="absolute inset-y-2 right-0.5 z-20 hidden w-12 cursor-ns-resize touch-none select-none sm:block"
	>
		<!-- Vertical track -->
		<div
			class="pointer-events-none absolute inset-y-1 right-1.5 w-0.5 rounded-full transition-opacity duration-200 {isHoveringRail || isDraggingRail
				? 'bg-[#2a3b58] opacity-100'
				: 'bg-[#1f2d45]/70 opacity-60'}"
		></div>

		<!-- Scroll position thumb dot -->
		<div
			class="pointer-events-none absolute right-[3px] h-3.5 w-1.5 -translate-y-1/2 rounded-full bg-accent-400/90 transition-opacity duration-150 {isScrolling || isHoveringRail || isDraggingRail
				? 'opacity-100'
				: 'opacity-45'}"
			style="top: {Math.max(2, Math.min(98, displayRatio * 100))}%;"
		></div>

		<!-- Year labels & month dots along the rail -->
		{#each timeline.scrubberStops as stop (stop.monthKey)}
			{#if stop.isYearFirst}
				<div
					class="pointer-events-none absolute right-2 -translate-y-1/2 pr-2 font-mono text-[10px] font-semibold tracking-tight transition-colors {isHoveringRail || isDraggingRail
						? 'text-slate-200'
						: 'text-slate-400'}"
					style="top: {Math.max(3, Math.min(97, stop.ratio * 100))}%;"
				>
					{stop.year}
				</div>
			{:else}
				<div
					class="pointer-events-none absolute right-[5px] h-1 w-1 -translate-y-1/2 rounded-full bg-slate-500/80"
					style="top: {Math.max(3, Math.min(97, stop.ratio * 100))}%;"
				></div>
			{/if}
		{/each}

		<!-- Active Floating Date Pill + Accent Guideline -->
		{#if showFloatingPill}
			<div
				class="pointer-events-none absolute right-0 flex -translate-y-1/2 items-center gap-1.5"
				style="top: {Math.max(3, Math.min(97, displayRatio * 100))}%;"
			>
				<span class="whitespace-nowrap rounded-lg border border-accent-500/45 bg-[#111929]/95 px-2.5 py-1 text-[11px] font-semibold text-white shadow-xl backdrop-blur-md">
					{displayLabel}
				</span>
				<span class="h-0.5 w-3 rounded-full bg-accent-400"></span>
			</div>
		{/if}
	</div>

	<!-- Compact Mobile Floating Date Indicator while scrolling -->
	{#if isScrolling && activeLabel}
		<div class="pointer-events-none absolute right-3 bottom-3 z-20 sm:hidden">
			<span class="rounded-full border border-accent-500/45 bg-[#111929]/95 px-3 py-1 text-[11px] font-semibold text-white shadow-xl backdrop-blur-md">
				{activeLabel}
			</span>
		</div>
	{/if}
{/if}
