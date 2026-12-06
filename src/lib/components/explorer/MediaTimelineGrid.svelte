<script lang="ts">
	import type { StorageNode } from '$lib/types';
	import type { MediaTimelineIndex } from '$lib/components/explorer/timeline';
	import { dragStore } from '$lib/stores/drag.svelte';
	import { formatBytes, getFileCategory } from '$lib/utils';
	import LazyThumb from '$lib/components/explorer/LazyThumb.svelte';
	import FileIcon from '$lib/components/explorer/FileIcon.svelte';
	import { Check, Link2, MoreVertical, Star, Users } from 'lucide-svelte';

	interface Props {
		timeline: MediaTimelineIndex;
		visibleCount: number;
		selectedIds: Set<string>;
		mediaKind: 'photos' | 'videos';
		onNodeClick: (node: StorageNode, e: MouseEvent) => void;
		onNodeDoubleClick: (node: StorageNode) => void;
		onNodeContextMenu: (e: MouseEvent, node: StorageNode) => void;
		onNodeDragStart: (e: DragEvent, node: StorageNode) => void;
		onNodeDragEnd: () => void;
		onToggleStar: (node: StorageNode) => void;
		onOpenMenuButton: (e: MouseEvent, node: StorageNode) => void;
		onToggleSelectDay: (dayNodes: StorageNode[]) => void;
	}

	let {
		timeline,
		visibleCount,
		selectedIds,
		mediaKind,
		onNodeClick,
		onNodeDoubleClick,
		onNodeContextMenu,
		onNodeDragStart,
		onNodeDragEnd,
		onToggleStar,
		onOpenMenuButton,
		onToggleSelectDay
	}: Props = $props();

	let visibleSections = $derived.by(() => {
		const sections: Array<{
			dayKey: string;
			monthKey: string;
			showMonthHeader: boolean;
			monthHeading: string;
			shortMonthLabel: string;
			dayLabel: string;
			items: StorageNode[];
			allDayItems: StorageNode[];
		}> = [];
		let remaining = visibleCount;
		for (const grp of timeline.allDayGroups) {
			if (remaining <= 0) break;
			const take = grp.items.length <= remaining ? grp.items : grp.items.slice(0, remaining);
			sections.push({
				dayKey: grp.dayKey,
				monthKey: grp.monthKey,
				showMonthHeader: grp.showMonthHeader,
				monthHeading: grp.monthHeading,
				shortMonthLabel: grp.shortMonthLabel,
				dayLabel: grp.dayLabel,
				items: take,
				allDayItems: grp.items
			});
			remaining -= take.length;
		}
		return sections;
	});
</script>

<div class="pb-6 pr-0 sm:pr-12">
	{#each visibleSections as section (section.dayKey)}
		{@const allDaySelected =
			section.allDayItems.length > 0 && section.allDayItems.every((n) => selectedIds.has(n.id))}
		<section class="mb-6 last:mb-2">
			{#if section.showMonthHeader}
				<h2
					class="mb-2 pt-2 text-lg font-bold tracking-tight text-white sm:text-xl"
					data-timeline-month={section.monthKey}
				>
					{section.monthHeading}
				</h2>
			{/if}

			<!-- Day Header (Google Photos style) -->
			<div
				data-timeline-day={section.dayKey}
				data-month-label={section.shortMonthLabel}
				class="group/day mb-2 flex items-center justify-between gap-2 py-0.5"
			>
				<div class="flex items-center gap-2">
					<button
						type="button"
						onclick={(e) => {
							e.stopPropagation();
							onToggleSelectDay(section.allDayItems);
						}}
						class="flex h-5 w-5 items-center justify-center rounded-full border transition-colors {allDaySelected
							? 'border-accent-400 bg-accent-500 text-white'
							: 'border-slate-600/80 bg-transparent text-transparent opacity-60 hover:border-accent-400 hover:opacity-100 group-hover/day:opacity-100'}"
						title={allDaySelected ? 'Desmarcar dia' : 'Selecionar todos deste dia'}
						aria-label={allDaySelected ? 'Desmarcar dia' : 'Selecionar todos deste dia'}
					>
						<Check class="h-3 w-3" />
					</button>
					<h3 class="text-xs font-semibold text-slate-200 sm:text-sm">
						{section.dayLabel}
					</h3>
					<span class="text-[11px] text-slate-500">
						{section.allDayItems.length}
						{mediaKind === 'videos'
							? section.allDayItems.length === 1
								? 'vídeo'
								: 'vídeos'
							: section.allDayItems.length === 1
								? 'foto'
								: 'fotos'}
					</span>
				</div>
			</div>

			<!-- Tight Google Photos Media Grid -->
			<div class="grid grid-cols-2 gap-1.5 sm:grid-cols-3 sm:gap-2 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
				{#each section.items as node (node.id)}
					{@const isSelected = selectedIds.has(node.id)}
					{@const isDragging = dragStore.draggingIds.has(node.id)}
					{@const cat = getFileCategory('file', node.mime_type, node.name)}
					{@const hasVisualThumb = !node.is_trashed && (cat === 'image' || cat === 'video')}
					<div
						data-node-id={node.id}
						draggable={!node.is_trashed && (node.permission === 'owner' || node.permission === 'editor')}
						ondragstart={(e) => onNodeDragStart(e, node)}
						ondragend={onNodeDragEnd}
						onclick={(e) => {
							if (e.ctrlKey || e.metaKey || e.shiftKey || selectedIds.size > 0) {
								onNodeClick(node, e);
							} else {
								e.stopPropagation();
								onNodeDoubleClick(node);
							}
						}}
						ondblclick={() => onNodeDoubleClick(node)}
						oncontextmenu={(e) => onNodeContextMenu(e, node)}
						role="button"
						tabindex="0"
						onkeydown={(e) => {
							if (e.key === 'Enter') onNodeDoubleClick(node);
						}}
						class="lizzart-timeline-tile group relative aspect-square w-full overflow-hidden rounded-lg bg-[#0e1525] transition-colors {isDragging
							? 'opacity-45'
							: ''} {isSelected
							? 'ring-2 ring-accent-400 ring-offset-2 ring-offset-[#0b101b]'
							: 'ring-1 ring-[#1f2d45]/70 hover:ring-accent-500/50'}"
					>
						{#if hasVisualThumb}
							<LazyThumb
								src="/api/files/{node.id}/thumb?v={encodeURIComponent(node.updated_at)}"
								alt={node.name}
								type={node.type}
								mime={node.mime_type}
								name={node.name}
								isVideo={cat === 'video'}
							/>
						{:else}
							<div class="flex h-full w-full items-center justify-center">
								<FileIcon type={node.type} mime={node.mime_type} name={node.name} size="lg" />
							</div>
						{/if}

						<!-- Top-left Selection Check & Share Badges -->
						{#if isSelected}
							<button
								type="button"
								onclick={(e) => {
									e.stopPropagation();
									onNodeClick(node, e);
								}}
								class="absolute top-2 left-2 flex h-5 w-5 items-center justify-center rounded-full bg-accent-500 text-white shadow-md"
								title="Desmarcar"
								aria-label="Desmarcar {node.name}"
							>
								<Check class="h-3.5 w-3.5" />
							</button>
						{:else}
							<button
								type="button"
								onclick={(e) => {
									e.stopPropagation();
									onNodeClick(node, e);
								}}
								class="absolute top-2 left-2 flex h-5 w-5 items-center justify-center rounded-full border border-white/60 bg-black/45 text-transparent opacity-0 transition-opacity hover:border-accent-400 hover:bg-accent-500/80 hover:text-white group-hover:opacity-100 focus:opacity-100"
								title="Selecionar"
								aria-label="Selecionar {node.name}"
							>
								<Check class="h-3 w-3" />
							</button>
							<div class="pointer-events-none absolute top-2 left-8 flex max-w-[60%] flex-wrap items-center gap-1">
								{#if (node.share_count ?? 0) > 0}
									<span class="inline-flex items-center gap-1 rounded-md bg-black/70 px-1.5 py-0.5 text-[10px] text-sky-300">
										<Users class="h-2.5 w-2.5" /> {node.share_count}
									</span>
								{/if}
								{#if (node.link_count ?? 0) > 0}
									<span class="inline-flex items-center gap-1 rounded-md bg-black/70 px-1.5 py-0.5 text-[10px] text-accent-300">
										<Link2 class="h-2.5 w-2.5" /> {node.link_count}
									</span>
								{/if}
							</div>
						{/if}

						<!-- Top-right Star Button -->
						{#if !node.is_trashed}
							<button
								type="button"
								onclick={(e) => {
									e.stopPropagation();
									onToggleStar(node);
								}}
								class="group/star absolute top-1 right-1 flex h-8 w-8 items-center justify-center rounded-lg transition-opacity {node.is_starred
									? 'opacity-100'
									: 'opacity-0 group-hover:opacity-100 focus:opacity-100'}"
								title={node.is_starred ? 'Remover dos favoritos' : 'Favoritar'}
								aria-label={node.is_starred ? 'Remover dos favoritos' : 'Favoritar'}
							>
								<span class="rounded-lg bg-black/60 p-1.5 transition-colors group-hover/star:bg-black/85">
									<Star
										class="h-3.5 w-3.5 {node.is_starred
											? 'fill-amber-400 text-amber-400'
											: 'text-slate-200'}"
									/>
								</span>
							</button>
						{/if}

						<!-- Subtle Bottom Hover Overlay (Filename + Size + Menu) -->
						<div class="pointer-events-none absolute inset-x-0 bottom-0 flex items-end justify-between gap-1 bg-gradient-to-t from-black/80 via-black/40 to-transparent px-2 pt-6 pb-1.5 opacity-0 transition-opacity duration-150 group-hover:opacity-100">
							<div class="min-w-0 flex-1">
								<p class="truncate text-[11px] font-medium text-white" title={node.name}>
									{node.name}
								</p>
								<p class="truncate text-[10px] text-slate-300/80">
									{formatBytes(node.size_bytes)}
								</p>
							</div>
							<button
								type="button"
								onclick={(e) => onOpenMenuButton(e, node)}
								class="pointer-events-auto shrink-0 rounded-md bg-black/50 p-1 text-slate-200 hover:bg-black/80 hover:text-white"
								aria-label="Opções de {node.name}"
							>
								<MoreVertical class="h-3.5 w-3.5" />
							</button>
						</div>
					</div>
				{/each}
			</div>
		</section>
	{/each}
</div>

<style>
	.lizzart-timeline-tile {
		content-visibility: auto;
		contain-intrinsic-size: auto 180px;
		contain: layout style paint;
	}
</style>
