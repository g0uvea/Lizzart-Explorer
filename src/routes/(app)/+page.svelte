<script lang="ts">
	import { untrack } from 'svelte';
	import { page } from '$app/stores';
	import { goto } from '$app/navigation';
	import type { BreadcrumbItem, StorageNode } from '$lib/types';
	import { quotaStore } from '$lib/stores/quota.svelte';
	import { workspaceStore } from '$lib/stores/workspace.svelte';
	import { transferManager, type UploadConflictMode } from '$lib/stores/transfers.svelte';
	import { dragStore, LIZZART_DRAG_MIME } from '$lib/stores/drag.svelte';
	import { toast } from '$lib/stores/toast.svelte';
	import { dialog } from '$lib/stores/dialog.svelte';
	import { i18n } from '$lib/stores/i18n.svelte';
	import { formatBytes, formatDate, getFileCategory, isPreviewable } from '$lib/utils';
	import FileIcon from '$lib/components/explorer/FileIcon.svelte';
	import LazyThumb from '$lib/components/explorer/LazyThumb.svelte';
	import MediaTimelineGrid from '$lib/components/explorer/MediaTimelineGrid.svelte';
	import MediaTimelineScrubber from '$lib/components/explorer/MediaTimelineScrubber.svelte';
	import AudioPlaylistsView from '$lib/components/explorer/AudioPlaylistsView.svelte';
	import UploadConflictModal from '$lib/components/explorer/UploadConflictModal.svelte';
	import { buildMediaTimeline } from '$lib/components/explorer/timeline';
	import { clearPendingThumbs } from '$lib/components/explorer/thumbQueue';
	import {
		Upload,
		FolderPlus,
		Search,
		LayoutGrid,
		List,
		ChevronRight,
		ChevronDown,
		FileUp,
		Star,
		Download,
		Share2,
		Pencil,
		FolderInput,
		Copy,
		Trash2,
		RotateCcw,
		Eye,
		ArrowUpDown,
		Users,
		Link2,
		X,
		CloudUpload,
		FolderOpen,
		Crop,
		CheckSquare,
		RefreshCw,
		Check,
		MoreVertical,
		Layers,
		Shield,
		Images,
		ListMusic
	} from 'lucide-svelte';

	let { data } = $props();

	let view = $derived($page.url.searchParams.get('view') || 'drive');
	let parentId = $derived($page.url.searchParams.get('folder') || null);
	let activeWs = $derived(workspaceStore.active);
	let activeWsId = $derived(activeWs?.id ?? null);

	let nodes = $state<StorageNode[]>([]);
	let breadcrumbs = $state<BreadcrumbItem[]>([
		{ id: null, name: workspaceStore.active?.name || 'Arquivos' }
	]);
	let currentPermission = $state<'owner' | 'editor' | 'viewer'>('viewer');
	let loading = $state(
		Boolean(workspaceStore.active?.id || $page.url.searchParams.get('view') === 'shared')
	);
	let hasLoadedOnce = $state(false);
	let loadSeq = 0;
	let loadAbortController: AbortController | null = null;

	let searchQuery = $state('');
	let debouncedSearch = $state('');
	let displayMode = $state<'grid' | 'list'>('grid');
	let sortBy = $state<'name' | 'date' | 'size'>('name');
	let sortDir = $state<'asc' | 'desc'>('asc');
	let mediaSortOverride = $state<{ by: 'name' | 'date' | 'size'; dir: 'asc' | 'desc' } | null>(null);
	let prefsInitialized = false;

	let isMediaView = $derived((view === 'photos' || view === 'videos') && !debouncedSearch);
	let effectiveSortBy = $derived<'name' | 'date' | 'size'>(
		isMediaView ? (mediaSortOverride?.by ?? 'date') : sortBy
	);
	let effectiveSortDir = $derived<'asc' | 'desc'>(
		isMediaView ? (mediaSortOverride?.dir ?? 'desc') : sortDir
	);
	let useMediaTimeline = $derived(
		isMediaView && displayMode === 'grid' && effectiveSortBy === 'date'
	);

	$effect(() => {
		void view;
		mediaSortOverride = null;
		previewNode = null;
		clearPendingThumbs();
	});

	$effect(() => {
		if (!prefsInitialized && data.user) {
			displayMode = data.user.default_view_mode;
			sortBy = data.user.default_sort_by;
			sortDir = data.user.default_sort_dir;
			prefsInitialized = true;
		}
	});

	function persistUiPrefs(patch: Record<string, string>) {
		fetch('/api/auth/profile', {
			method: 'PATCH',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(patch)
		}).catch(() => {});
	}

	function setDisplayMode(mode: 'grid' | 'list') {
		displayMode = mode;
		persistUiPrefs({ default_view_mode: mode });
	}

	let fileInputEl = $state<HTMLInputElement | null>(null);
	let folderInputEl = $state<HTMLInputElement | null>(null);
	let contentAreaEl = $state<HTMLDivElement | null>(null);
	let externalDragOver = $state(false);
	let uploadMenuOpen = $state(false);

	// Internal Drag & Drop targets
	let dropHoverFolderId = $state<string | null>(null);
	let dropHoverCrumbIdx = $state<number | null>(null);

	// Multi-selection + Bounded Marquee Rectangle
	let selectedIds = $state<Set<string>>(new Set());
	let lastClickedId = $state<string | null>(null);
	let marquee = $state<{
		startX: number;
		startY: number;
		curX: number;
		curY: number;
		additive: boolean;
		initialSelection: Set<string>;
	} | null>(null);

	// Custom Context Menu (floating on desktop, bottom-sheet on mobile)
	let contextMenu = $state<{
		x: number;
		y: number;
		targetNode: StorageNode | null;
	} | null>(null);

	// Modals
	let previewNode = $state<StorageNode | null>(null);
	let cropNode = $state<StorageNode | null>(null);
	let shareNode = $state<StorageNode | null>(null);
	let moveNodes = $state<StorageNode[] | null>(null);
	let albumNodes = $state<StorageNode[] | null>(null);
	let playlistNodes = $state<StorageNode[] | null>(null);

	let showNewFolderModal = $state(false);
	let newFolderName = $state('');

	// Progressive windowing: render items in smooth batches as the user scrolls so large libraries
	// (300–1200+ photos/videos) never freeze the main thread on initial paint or scroll.
	const INITIAL_VISIBLE = 60;
	const BATCH_INCREMENT = 60;
	let visibleCount = $state(INITIAL_VISIBLE);
	let loadMoreSentinelEl = $state<HTMLDivElement | null>(null);
	let visibleNodes = $derived(nodes.length > visibleCount ? nodes.slice(0, visibleCount) : nodes);
	let hasMoreNodes = $derived(visibleCount < nodes.length);
	let mediaTimeline = $derived(
		useMediaTimeline ? buildMediaTimeline(nodes, i18n.bcp47 || 'pt-BR') : null
	);

	function toggleSelectDay(dayNodes: StorageNode[]) {
		const allSelected = dayNodes.length > 0 && dayNodes.every((n) => selectedIds.has(n.id));
		const next = new Set(selectedIds);
		for (const n of dayNodes) {
			if (allSelected) next.delete(n.id);
			else next.add(n.id);
		}
		selectedIds = next;
	}

	$effect(() => {
		const root = contentAreaEl;
		const sentinel = loadMoreSentinelEl;
		if (!root || !sentinel || !hasMoreNodes) return;

		const obs = new IntersectionObserver(
			(entries) => {
				if (entries.some((e) => e.isIntersecting)) {
					visibleCount = Math.min(nodes.length, visibleCount + BATCH_INCREMENT);
				}
			},
			{
				root,
				rootMargin: '600px 0px',
				threshold: 0
			}
		);
		obs.observe(sentinel);
		return () => obs.disconnect();
	});

	let renameNode = $state<StorageNode | null>(null);
	let renameValue = $state('');

	let selectedNodes = $derived(nodes.filter((n) => selectedIds.has(n.id)));

	let searchTimer: ReturnType<typeof setTimeout> | null = null;
	function handleSearchInput(val: string) {
		searchQuery = val;
		if (searchTimer) clearTimeout(searchTimer);
		const delay = data.perf?.searchDebounceMs ?? 280;
		searchTimer = setTimeout(() => {
			debouncedSearch = val.trim();
		}, delay);
	}

	async function loadNodes() {
		const seq = ++loadSeq;
		if (loadAbortController) {
			loadAbortController.abort();
		}
		const controller = new AbortController();
		loadAbortController = controller;

		selectedIds = new Set();
		contextMenu = null;
		clearPendingThumbs();

		if (view !== 'shared' && !activeWsId) {
			nodes = [];
			breadcrumbs = [{ id: null, name: 'Sem Workspace' }];
			currentPermission = 'viewer';
			loading = false;
			hasLoadedOnce = true;
			return;
		}

		loading = true;
		try {
			const params = new URLSearchParams();
			params.set('view', view);
			if (activeWsId && view !== 'shared') params.set('workspaceId', activeWsId);
			if (parentId) params.set('parentId', parentId);
			if (debouncedSearch) params.set('search', debouncedSearch);
			params.set('sort', effectiveSortBy);
			params.set('dir', effectiveSortDir);

			const res = await fetch(`/api/files?${params.toString()}`, {
				signal: controller.signal
			});
			const payload = await res.json();
			if (seq !== loadSeq) return;
			if (!res.ok) {
				toast.error(payload.error || 'Erro ao carregar arquivos.');
				return;
			}
			nodes = payload.nodes;
			visibleCount = INITIAL_VISIBLE;
			if (contentAreaEl) contentAreaEl.scrollTop = 0;
			breadcrumbs = payload.breadcrumbs;
			currentPermission = payload.currentPermission || 'viewer';
			if (payload.quota && activeWs) {
				quotaStore.sync(payload.quota.used_bytes, payload.quota.quota_bytes, activeWs.name);
				workspaceStore.updateActiveUsage(payload.quota.used_bytes, payload.quota.quota_bytes);
			}
		} catch (err) {
			if (err instanceof DOMException && err.name === 'AbortError') return;
			if (seq === loadSeq) {
				toast.error('Erro de conexão ao listar arquivos.');
			}
		} finally {
			if (seq === loadSeq) {
				loading = false;
				hasLoadedOnce = true;
			}
		}
	}

	$effect(() => {
		void view;
		void activeWsId;
		void parentId;
		void debouncedSearch;
		void effectiveSortBy;
		void effectiveSortDir;
		void dragStore.version;
		untrack(() => {
			void loadNodes();
		});
	});

	let canWriteHere = $derived(
		!debouncedSearch &&
			((view === 'drive' && Boolean(activeWsId)) || (view === 'shared' && Boolean(parentId))) &&
			(currentPermission === 'owner' || currentPermission === 'editor')
	);

	function isMediaNode(node: StorageNode): boolean {
		if (node.type !== 'file' || node.is_trashed) return false;
		const cat = getFileCategory('file', node.mime_type, node.name);
		return cat === 'image' || cat === 'video';
	}

	function isAudioNode(node: StorageNode): boolean {
		if (node.type !== 'file' || node.is_trashed) return false;
		return getFileCategory('file', node.mime_type, node.name) === 'audio';
	}

	function canCropNode(node: StorageNode): boolean {
		if (node.type !== 'file' || node.is_trashed) return false;
		const isGif =
			(node.mime_type || '').toLowerCase() === 'image/gif' ||
			node.name.toLowerCase().endsWith('.gif');
		return getFileCategory('file', node.mime_type, node.name) === 'image' && !isGif;
	}

	function openFolder(folderId: string | null) {
		searchQuery = '';
		debouncedSearch = '';
		selectedIds = new Set();
		const params = new URLSearchParams();
		if (view !== 'drive') params.set('view', view);
		if (activeWsId && view !== 'shared') params.set('ws', activeWsId);
		if (folderId) params.set('folder', folderId);
		const qs = params.toString();
		goto(qs ? `/?${qs}` : '/');
	}

	// ---- Touch devices: long-press to select, tap to toggle while selecting ----
	// Phones/tablets have no Ctrl/Shift, so without this there is no way to multi-select.
	let selectionMode = $state(false);
	// Native HTML5 drag on touch screens hijacks long-press (Android) — only enable it for mouse/pen
	let coarsePointer = $state(false);
	$effect(() => {
		if (typeof window === 'undefined' || !window.matchMedia) return;
		const mq = window.matchMedia('(pointer: coarse)');
		coarsePointer = mq.matches;
		const onChange = () => (coarsePointer = mq.matches);
		mq.addEventListener?.('change', onChange);
		return () => mq.removeEventListener?.('change', onChange);
	});
	let longPressTimer: ReturnType<typeof setTimeout> | null = null;
	let longPressOrigin: { x: number; y: number } | null = null;
	let suppressNextClick = false;

	$effect(() => {
		if (selectedIds.size === 0) selectionMode = false;
	});

	function isTouchLike(e?: Event): boolean {
		if (e && (e as PointerEvent).pointerType === 'touch') return true;
		if (typeof window === 'undefined') return false;
		return window.innerWidth < 640 || Boolean(window.matchMedia?.('(pointer: coarse)').matches);
	}

	function cancelLongPress() {
		if (longPressTimer) clearTimeout(longPressTimer);
		longPressTimer = null;
		longPressOrigin = null;
	}

	function beginTouchSelection(node: StorageNode) {
		cancelLongPress();
		suppressNextClick = true;
		selectionMode = true;
		contextMenu = null;
		const next = new Set(selectedIds);
		next.add(node.id);
		selectedIds = next;
		lastClickedId = node.id;
		try {
			navigator.vibrate?.(12);
		} catch {
			// vibration unsupported
		}
	}

	function onNodePointerDown(e: PointerEvent, node: StorageNode) {
		suppressNextClick = false;
		if (e.pointerType !== 'touch') return;
		cancelLongPress();
		longPressOrigin = { x: e.clientX, y: e.clientY };
		longPressTimer = setTimeout(() => beginTouchSelection(node), 480);
	}

	function onNodePointerMove(e: PointerEvent) {
		if (!longPressOrigin) return;
		if (Math.hypot(e.clientX - longPressOrigin.x, e.clientY - longPressOrigin.y) > 10) {
			cancelLongPress();
		}
	}

	function selectAllVisible() {
		selectedIds = new Set(nodes.map((n) => n.id));
	}

	function clearSelection() {
		selectedIds = new Set();
		selectionMode = false;
	}

	function handleNodeClick(node: StorageNode, e: MouseEvent) {
		e.stopPropagation();
		contextMenu = null;

		if (suppressNextClick) {
			suppressNextClick = false;
			return;
		}

		// While in touch selection mode, taps toggle items instead of opening them
		if (selectionMode && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
			const next = new Set(selectedIds);
			if (next.has(node.id)) next.delete(node.id);
			else next.add(node.id);
			selectedIds = next;
			lastClickedId = node.id;
			return;
		}

		if (e.shiftKey && lastClickedId) {
			const idxA = nodes.findIndex((n) => n.id === lastClickedId);
			const idxB = nodes.findIndex((n) => n.id === node.id);
			if (idxA !== -1 && idxB !== -1) {
				const [from, to] = idxA < idxB ? [idxA, idxB] : [idxB, idxA];
				const next = new Set(e.ctrlKey || e.metaKey ? selectedIds : []);
				for (let i = from; i <= to; i++) next.add(nodes[i].id);
				selectedIds = next;
				return;
			}
		}

		if (e.ctrlKey || e.metaKey) {
			const next = new Set(selectedIds);
			if (next.has(node.id)) next.delete(node.id);
			else next.add(node.id);
			selectedIds = next;
			lastClickedId = node.id;
			return;
		}

		// Touch devices (phones AND tablets): a single tap opens, since double-tap is unreliable there
		if (isTouchLike(e) && !node.is_trashed) {
			if (node.type === 'folder') {
				openFolder(node.id);
				return;
			}
			previewNode = node;
			return;
		}

		selectedIds = new Set([node.id]);
		lastClickedId = node.id;
	}

	function handleNodeDoubleClick(node: StorageNode) {
		if (node.is_trashed) return;
		if (node.type === 'folder') {
			openFolder(node.id);
		} else {
			previewNode = node;
		}
	}

	function onNodeDragStart(e: DragEvent, node: StorageNode) {
		if (node.is_trashed || (node.permission !== 'owner' && node.permission !== 'editor')) {
			e.preventDefault();
			return;
		}
		contextMenu = null;

		let itemsToDrag: StorageNode[];
		if (selectedIds.has(node.id)) {
			itemsToDrag = selectedNodes.filter(
				(n) => !n.is_trashed && (n.permission === 'owner' || n.permission === 'editor')
			);
		} else {
			selectedIds = new Set([node.id]);
			itemsToDrag = [node];
		}

		if (e.dataTransfer) {
			e.dataTransfer.effectAllowed = 'move';
			e.dataTransfer.setData(LIZZART_DRAG_MIME, JSON.stringify(itemsToDrag.map((i) => i.id)));
			e.dataTransfer.setData('text/plain', itemsToDrag.map((i) => i.name).join(', '));

			if (typeof document !== 'undefined') {
				const ghost = document.createElement('div');
				ghost.style.cssText =
					'position:fixed;top:-1000px;left:-1000px;z-index:9999;pointer-events:none;' +
					'display:inline-flex;align-items:center;gap:10px;max-width:260px;' +
					'padding:8px 14px;border-radius:12px;background:#131c2e;border:1px solid #2a3b58;' +
					'box-shadow:0 12px 28px rgba(0,0,0,0.45);color:#f8fafc;' +
					'font-family:Inter,ui-sans-serif,system-ui,sans-serif;font-size:13px;font-weight:600;';

				const cat = node.type === 'folder' ? 'folder' : getFileCategory('file', node.mime_type, node.name);
				const badgeBg =
					cat === 'folder'
						? '#059669'
						: cat === 'image'
							? '#e11d48'
							: cat === 'video'
								? '#7c3aed'
								: cat === 'audio'
									? '#0284c7'
									: '#475569';

				const badge = document.createElement('span');
				badge.style.cssText = `display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;border-radius:7px;background:${badgeBg};color:#fff;flex-shrink:0;font-size:11px;font-weight:700;`;
				badge.textContent =
					cat === 'folder'
						? '📁'
						: cat === 'image'
							? '🖼'
							: cat === 'video'
								? '🎬'
								: cat === 'audio'
									? '🎵'
									: '📄';

				const label = document.createElement('span');
				label.style.cssText = 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
				label.textContent = itemsToDrag.length === 1 ? node.name : `${itemsToDrag.length} itens`;

				ghost.appendChild(badge);
				ghost.appendChild(label);
				document.body.appendChild(ghost);
				e.dataTransfer.setDragImage(ghost, 20, 20);

				requestAnimationFrame(() => {
					ghost.remove();
					dragStore.start(itemsToDrag);
				});
				return;
			}
		}
		requestAnimationFrame(() => {
			dragStore.start(itemsToDrag);
		});
	}

	function onNodeDragEnd() {
		dragStore.end();
		dropHoverFolderId = null;
		dropHoverCrumbIdx = null;
	}

	function isInternalDrag(e: DragEvent): boolean {
		return dragStore.active || Boolean(e.dataTransfer?.types.includes(LIZZART_DRAG_MIME));
	}

	function onFolderDragOver(e: DragEvent, targetFolder: StorageNode) {
		if (targetFolder.type !== 'folder' || targetFolder.is_trashed) return;
		if (!isInternalDrag(e)) return;
		if (dragStore.draggingIds.has(targetFolder.id)) return;
		e.preventDefault();
		e.stopPropagation();
		if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
		dropHoverFolderId = targetFolder.id;
	}

	async function onFolderDrop(e: DragEvent, targetFolder: StorageNode) {
		if (targetFolder.type !== 'folder' || targetFolder.is_trashed) return;
		if (!isInternalDrag(e)) return;
		e.preventDefault();
		e.stopPropagation();
		dropHoverFolderId = null;

		let sourceItems = dragStore.draggingNodes;
		if (sourceItems.length === 0 && e.dataTransfer) {
			try {
				const raw = e.dataTransfer.getData(LIZZART_DRAG_MIME);
				if (raw) {
					const ids = new Set(JSON.parse(raw) as string[]);
					sourceItems = nodes.filter((n) => ids.has(n.id));
				}
			} catch {
				// ignore malformed drag payload
			}
		}

		const items = sourceItems.filter((n) => n.id !== targetFolder.id);
		dragStore.end();
		if (items.length === 0) return;

		await moveItemsToParent(items, targetFolder.id, targetFolder.name);
	}

	function onCrumbDragOver(e: DragEvent, idx: number, crumb: BreadcrumbItem) {
		if (!isInternalDrag(e)) return;
		if (view !== 'drive') return;
		if (crumb.id && dragStore.draggingIds.has(crumb.id)) return;
		e.preventDefault();
		e.stopPropagation();
		if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
		dropHoverCrumbIdx = idx;
	}

	async function onCrumbDrop(e: DragEvent, crumb: BreadcrumbItem) {
		if (!isInternalDrag(e) || view !== 'drive') return;
		e.preventDefault();
		e.stopPropagation();
		dropHoverCrumbIdx = null;

		const items = dragStore.draggingNodes.filter((n) => n.id !== crumb.id);
		dragStore.end();
		if (items.length === 0) return;

		await moveItemsToParent(items, crumb.id, crumb.name);
	}

	async function moveItemsToParent(
		items: StorageNode[],
		targetParentId: string | null,
		targetLabel: string
	) {
		let moved = 0;
		for (const item of items) {
			if (item.parent_id === targetParentId) continue;
			const res = await fetch(`/api/files/${item.id}`, {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ parent_id: targetParentId })
			});
			if (res.ok) {
				moved++;
			} else {
				const err = await res.json().catch(() => ({}));
				toast.error(err.error || `Erro ao mover "${item.name}".`);
			}
		}
		if (moved > 0) {
			toast.success(
				moved === 1
					? `"${items[0].name}" movido para "${targetLabel}"!`
					: `${moved} itens movidos para "${targetLabel}"!`
			);
			await loadNodes();
		}
	}

	// Marquee strictly confined to contentAreaEl (desktop mouse only)
	let marqueeBounds = $state<DOMRect | null>(null);
	let marqueeNodeRects: Array<{ id: string; left: number; right: number; top: number; bottom: number }> = [];
	let marqueeRaf: number | null = null;
	let pendingMarqueeEvent: MouseEvent | null = null;

	function onContentMouseDown(e: MouseEvent) {
		if (e.button !== 0 || !contentAreaEl || window.innerWidth < 640) return;
		contextMenu = null;

		const target = e.target as HTMLElement;
		if (target.closest('[data-node-id]') || target.closest('button, a, input, select')) {
			return;
		}

		// Read all geometric bounds once before writing reactive state to avoid forced reflows
		const bounds = contentAreaEl.getBoundingClientRect();
		marqueeBounds = bounds;
		marqueeNodeRects = Array.from(contentAreaEl.querySelectorAll<HTMLElement>('[data-node-id]'))
			.map((el) => {
				const r = el.getBoundingClientRect();
				return {
					id: el.dataset.nodeId || '',
					left: r.left,
					right: r.right,
					top: r.top,
					bottom: r.bottom
				};
			})
			.filter((r) => Boolean(r.id));

		const startX = Math.max(0, Math.min(bounds.width, e.clientX - bounds.left));
		const startY = Math.max(0, Math.min(bounds.height, e.clientY - bounds.top));

		const additive = e.ctrlKey || e.metaKey || e.shiftKey;
		const initialSelection = additive ? new Set(selectedIds) : new Set<string>();
		if (!additive) {
			selectedIds = new Set();
		}

		marquee = {
			startX,
			startY,
			curX: startX,
			curY: startY,
			additive,
			initialSelection
		};

		window.addEventListener('mousemove', onMarqueeMove);
		window.addEventListener('mouseup', onMarqueeUp);
	}

	function onMarqueeMove(e: MouseEvent) {
		pendingMarqueeEvent = e;
		if (marqueeRaf !== null) return;
		marqueeRaf = requestAnimationFrame(() => {
			marqueeRaf = null;
			const ev = pendingMarqueeEvent;
			if (!ev || !marquee || !marqueeBounds) return;
			const bounds = marqueeBounds;

			const curX = Math.max(0, Math.min(bounds.width, ev.clientX - bounds.left));
			const curY = Math.max(0, Math.min(bounds.height, ev.clientY - bounds.top));
			marquee = { ...marquee, curX, curY };

			const relLeft = Math.min(marquee.startX, curX);
			const relRight = Math.max(marquee.startX, curX);
			const relTop = Math.min(marquee.startY, curY);
			const relBottom = Math.max(marquee.startY, curY);

			if (relRight - relLeft < 4 && relBottom - relTop < 4) return;

			const vpLeft = bounds.left + relLeft;
			const vpRight = bounds.left + relRight;
			const vpTop = bounds.top + relTop;
			const vpBottom = bounds.top + relBottom;

			const next = new Set(marquee.additive ? marquee.initialSelection : []);
			for (const rect of marqueeNodeRects) {
				if (
					rect.left <= vpRight &&
					rect.right >= vpLeft &&
					rect.top <= vpBottom &&
					rect.bottom >= vpTop
				) {
					next.add(rect.id);
				}
			}
			selectedIds = next;
		});
	}

	function onMarqueeUp() {
		if (marqueeRaf !== null) {
			cancelAnimationFrame(marqueeRaf);
			marqueeRaf = null;
		}
		pendingMarqueeEvent = null;
		marqueeBounds = null;
		marqueeNodeRects = [];
		marquee = null;
		window.removeEventListener('mousemove', onMarqueeMove);
		window.removeEventListener('mouseup', onMarqueeUp);
	}

	function computeMenuPosition(
		preferredX: number,
		flippedX: number,
		preferredY: number,
		flippedY: number,
		menuWidth = 236,
		menuHeight = 360
	): { x: number; y: number } {
		const pad = 10;
		const x =
			preferredX + menuWidth <= window.innerWidth - pad
				? preferredX
				: flippedX >= pad
					? flippedX
					: window.innerWidth - menuWidth - pad;
		const y =
			preferredY + menuHeight <= window.innerHeight - pad
				? preferredY
				: flippedY >= pad
					? flippedY
					: window.innerHeight - menuHeight - pad;
		return { x: Math.max(8, x), y: Math.max(8, y) };
	}

	function openContextMenu(e: MouseEvent, targetNode: StorageNode | null) {
		e.preventDefault();
		e.stopPropagation();

		if (targetNode && (e as PointerEvent).pointerType === 'touch') {
			beginTouchSelection(targetNode);
			return;
		}
		if (suppressNextClick) return;

		if (targetNode && !selectedIds.has(targetNode.id)) {
			selectedIds = new Set([targetNode.id]);
			lastClickedId = targetNode.id;
		}

		const menuWidth = 236;
		const menuHeight = 360;
		const { x, y } = computeMenuPosition(
			e.clientX + 10,
			e.clientX - menuWidth - 10,
			e.clientY + 6,
			e.clientY - menuHeight - 6,
			menuWidth,
			menuHeight
		);

		contextMenu = { x, y, targetNode };
	}

	function openMenuFromButton(e: MouseEvent, node: StorageNode) {
		e.stopPropagation();
		const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
		if (!selectedIds.has(node.id)) {
			selectedIds = new Set([node.id]);
		}
		const menuWidth = 236;
		const menuHeight = 360;
		const { x, y } = computeMenuPosition(
			rect.right + 10,
			rect.left - menuWidth - 10,
			rect.top,
			rect.bottom - menuHeight,
			menuWidth,
			menuHeight
		);
		contextMenu = { x, y, targetNode: node };
	}

	function runMenuAction(action: (node: StorageNode | null, multi: StorageNode[]) => void) {
		const node = contextMenu?.targetNode ?? null;
		const multi = [...selectedNodes];
		contextMenu = null;
		action(node, multi);
	}

	function handleWindowKeyDown(e: KeyboardEvent) {
		const activeTag = (document.activeElement?.tagName || '').toLowerCase();
		if (['input', 'textarea', 'select'].includes(activeTag)) return;

		if (e.key === 'Escape') {
			contextMenu = null;
			clearSelection();
		} else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
			e.preventDefault();
			selectedIds = new Set(nodes.map((n) => n.id));
		} else if (e.key === 'Delete' && selectedNodes.length > 0 && !previewNode && !cropNode) {
			e.preventDefault();
			if (view === 'trash') bulkDeletePermanent(selectedNodes);
			else bulkTrash(selectedNodes);
		}
	}

	function onExternalDragOver(e: DragEvent) {
		if (isInternalDrag(e)) {
			e.preventDefault();
			if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
			return;
		}
		if (!e.dataTransfer?.types.includes('Files')) return;
		e.preventDefault();
		if (canWriteHere) externalDragOver = true;
	}

	function readAllDirectoryEntries(reader: FileSystemDirectoryReader): Promise<FileSystemEntry[]> {
		return new Promise((resolve, reject) => {
			const all: FileSystemEntry[] = [];
			const nextBatch = () => {
				reader.readEntries((batch) => {
					if (batch.length === 0) resolve(all);
					else {
						all.push(...batch);
						nextBatch();
					}
				}, reject);
			};
			nextBatch();
		});
	}

	function fileFromEntry(entry: FileSystemFileEntry): Promise<File> {
		return new Promise((resolve, reject) => {
			entry.file(resolve, reject);
		});
	}

	async function collectDroppedEntry(
		entry: FileSystemEntry,
		parentRelDir: string,
		outFiles: Array<{ file: File; relDir: string }>,
		outDirs: Set<string>
	): Promise<void> {
		if (entry.isFile) {
			const file = await fileFromEntry(entry as FileSystemFileEntry);
			outFiles.push({ file, relDir: parentRelDir });
		} else if (entry.isDirectory) {
			const dirPath = parentRelDir ? `${parentRelDir}/${entry.name}` : entry.name;
			outDirs.add(dirPath);
			const reader = (entry as FileSystemDirectoryEntry).createReader();
			const children = await readAllDirectoryEntries(reader);
			for (const child of children) {
				await collectDroppedEntry(child, dirPath, outFiles, outDirs);
			}
		}
	}

	async function ensureRemoteFolderPath(
		relDir: string,
		rootParentId: string | null,
		wsId: string,
		cache: Map<string, Promise<string | null>>
	): Promise<string | null> {
		if (!relDir) return rootParentId;
		const cached = cache.get(relDir);
		if (cached) return cached;

		const promise = (async () => {
			const parts = relDir.split('/').filter(Boolean);
			const folderName = parts[parts.length - 1];
			const parentRel = parts.slice(0, -1).join('/');
			const resolvedParentId = await ensureRemoteFolderPath(parentRel, rootParentId, wsId, cache);

			const res = await fetch('/api/files/folder', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					name: folderName,
					workspaceId: wsId,
					parentId: resolvedParentId
				})
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error(err.error || `Falha ao criar pasta "${folderName}"`);
			}
			const payload = await res.json();
			return (payload.node?.id as string) ?? resolvedParentId;
		})();

		cache.set(relDir, promise);
		return promise;
	}

	let uploadConflictState = $state<{
		duplicateCount: number;
		totalCount: number;
		conflictNames: string[];
		resolve: (action: 'overwrite' | 'copy' | 'cancel') => void;
	} | null>(null);

	async function resolveUploadConflicts(
		targetWsId: string,
		checkItems: Array<{ parentId: string | null; fileName: string }>,
		totalCount: number
	): Promise<UploadConflictMode | null> {
		if (checkItems.length === 0) return 'keep';

		try {
			const res = await fetch('/api/files/upload/check-conflicts', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					workspaceId: targetWsId || null,
					items: checkItems
				})
			});
			const data = await res.json().catch(() => ({}));
			if (!res.ok) {
				toast.error(data.error || 'Falha ao verificar arquivos repetidos.');
				return null;
			}

			const conflicts = Array.isArray(data.conflicts)
				? (data.conflicts as Array<{ fileName: string }>)
				: [];
			if (conflicts.length === 0) return 'keep';

			const action = await new Promise<'overwrite' | 'copy' | 'cancel'>((resolve) => {
				uploadConflictState = {
					duplicateCount: conflicts.length,
					totalCount,
					conflictNames: conflicts.map((c) => c.fileName),
					resolve
				};
			});
			uploadConflictState = null;

			if (action === 'cancel') return null;
			return action;
		} catch {
			toast.error('Erro de conexão ao verificar arquivos repetidos.');
			return null;
		}
	}

	async function uploadStructuredFiles(
		items: Array<{ file: File; relDir: string }>,
		extraDirs: string[] = []
	) {
		if (!canWriteHere) {
			toast.warning(
				'Selecione uma Workspace com permissão de Gestor/Editor ou uma pasta compartilhada editável para fazer upload.'
			);
			return;
		}
		const targetWsId = activeWsId || '';
		const rootParentId = parentId;

		const rootItems = items.filter((i) => !i.relDir);
		let conflictMode: UploadConflictMode = 'keep';
		if (rootItems.length > 0) {
			const resolved = await resolveUploadConflicts(
				targetWsId,
				rootItems.map((i) => ({ parentId: rootParentId, fileName: i.file.name })),
				rootItems.length
			);
			if (!resolved) return;
			conflictMode = resolved;
		}

		const folderCache = new Map<string, Promise<string | null>>();

		try {
			for (const dir of extraDirs) {
				if (dir) await ensureRemoteFolderPath(dir, rootParentId, targetWsId, folderCache);
			}

			const grouped = new Map<string, { targetParentId: string | null; files: File[] }>();
			for (const item of items) {
				const targetParentId = await ensureRemoteFolderPath(
					item.relDir,
					rootParentId,
					targetWsId,
					folderCache
				);
				const key = targetParentId ?? '__root__';
				let group = grouped.get(key);
				if (!group) {
					group = { targetParentId, files: [] };
					grouped.set(key, group);
				}
				group.files.push(item.file);
			}

			if (extraDirs.length > 0 && items.length === 0) {
				await loadNodes();
				return;
			}

			for (const group of grouped.values()) {
				transferManager.enqueueUploads(
					group.files,
					targetWsId,
					group.targetParentId,
					() => {
						loadNodes();
					},
					conflictMode
				);
			}
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'Erro ao criar estrutura de pastas.');
		}
	}

	async function onExternalDrop(e: DragEvent) {
		if (isInternalDrag(e)) return;
		e.preventDefault();
		externalDragOver = false;

		const rawItems = e.dataTransfer?.items;
		const entries: FileSystemEntry[] = [];
		if (rawItems) {
			for (let i = 0; i < rawItems.length; i++) {
				const entry = rawItems[i].webkitGetAsEntry?.();
				if (entry) entries.push(entry);
			}
		}

		if (entries.length > 0) {
			const hasDirectory = entries.some((entry) => entry.isDirectory);
			if (hasDirectory) {
				const collectedFiles: Array<{ file: File; relDir: string }> = [];
				const collectedDirs = new Set<string>();
				try {
					for (const entry of entries) {
						await collectDroppedEntry(entry, '', collectedFiles, collectedDirs);
					}
					await uploadStructuredFiles(collectedFiles, [...collectedDirs]);
				} catch {
					toast.error('Não foi possível ler os arquivos dentro da pasta.');
				}
				return;
			}
		}

		if (e.dataTransfer?.files?.length) {
			uploadFiles(e.dataTransfer.files);
		}
	}

	async function uploadFiles(fileList: FileList | File[]) {
		const files = Array.from(fileList);
		if (files.length === 0) return;

		if (!canWriteHere) {
			toast.warning(
				'Selecione uma Workspace com permissão de Gestor/Editor ou uma pasta compartilhada editável para fazer upload.'
			);
			return;
		}

		const targetWsId = activeWsId || '';
		const targetParentId = parentId;
		const conflictMode = await resolveUploadConflicts(
			targetWsId,
			files.map((f) => ({ parentId: targetParentId, fileName: f.name })),
			files.length
		);
		if (!conflictMode) return;

		transferManager.enqueueUploads(
			files,
			targetWsId,
			targetParentId,
			() => {
				loadNodes();
			},
			conflictMode
		);
	}

	function downloadNode(node: StorageNode) {
		if (node.type !== 'file') return;
		transferManager.enqueueDownload(node.id, node.name, node.size_bytes, node.mime_type);
	}

	function bulkDownload(items: StorageNode[]) {
		const files = items.filter((n) => n.type === 'file');
		if (files.length === 0) {
			toast.info('Selecione pelo menos um arquivo para baixar.');
			return;
		}
		for (const f of files) downloadNode(f);
	}

	async function createFolder(e: SubmitEvent) {
		e.preventDefault();
		if (!newFolderName.trim()) return;
		const res = await fetch('/api/files/folder', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				name: newFolderName.trim(),
				workspaceId: activeWsId,
				parentId
			})
		});
		const payload = await res.json();
		if (!res.ok) {
			toast.error(payload.error || 'Erro ao criar pasta.');
			return;
		}
		toast.success(`Pasta "${payload.node.name}" criada!`);
		newFolderName = '';
		showNewFolderModal = false;
		await loadNodes();
	}

	async function toggleStar(node: StorageNode) {
		const next = !node.is_starred;
		const res = await fetch(`/api/files/${node.id}`, {
			method: 'PATCH',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ is_starred: next })
		});
		if (res.ok) {
			node.is_starred = next;
			toast.info(next ? 'Adicionado aos favoritos.' : 'Removido dos favoritos.');
			if (view === 'starred') await loadNodes();
		}
	}

	async function submitRename(e: SubmitEvent) {
		e.preventDefault();
		if (!renameNode || !renameValue.trim()) return;
		const res = await fetch(`/api/files/${renameNode.id}`, {
			method: 'PATCH',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ name: renameValue.trim() })
		});
		const payload = await res.json();
		if (!res.ok) {
			toast.error(payload.error || 'Falha ao renomear.');
			return;
		}
		toast.success('Item renomeado!');
		renameNode = null;
		await loadNodes();
	}

	async function copyFile(node: StorageNode) {
		const res = await fetch(`/api/files/${node.id}/copy`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ workspaceId: activeWsId || node.workspace_id })
		});
		const payload = await res.json();
		if (!res.ok) {
			toast.error(payload.error || 'Falha ao duplicar arquivo.');
			return;
		}
		toast.success(`Cópia criada: "${payload.name}"`);
		await loadNodes();
	}

	async function trashNode(node: StorageNode) {
		const res = await fetch(`/api/files/${node.id}`, { method: 'DELETE' });
		if (!res.ok) {
			const payload = await res.json().catch(() => ({}));
			toast.error(payload.error || 'Não foi possível mover para a lixeira.');
			return;
		}
		toast.info(`"${node.name}" movido para a lixeira.`);
		await loadNodes();
	}

	async function bulkTrash(items: StorageNode[]) {
		const deletable = items.filter((n) => n.permission === 'owner' || n.permission === 'editor');
		if (deletable.length === 0) return;
		for (const n of deletable) {
			await fetch(`/api/files/${n.id}`, { method: 'DELETE' });
		}
		toast.info(`${deletable.length} item(ns) movido(s) para a lixeira.`);
		await loadNodes();
	}

	async function restoreNode(node: StorageNode) {
		const res = await fetch(`/api/files/${node.id}`, {
			method: 'PATCH',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ restore: true })
		});
		if (res.ok) {
			toast.success(`"${node.name}" restaurado!`);
			await loadNodes();
		}
	}

	async function bulkRestore(items: StorageNode[]) {
		for (const n of items) {
			await fetch(`/api/files/${n.id}`, {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ restore: true })
			});
		}
		toast.success(`${items.length} item(ns) restaurado(s)!`);
		await loadNodes();
	}

	async function deletePermanent(node: StorageNode) {
		const ok = await dialog.confirm({
			title: 'Excluir permanentemente',
			message: `Excluir permanentemente "${node.name}"? Esta ação não pode ser desfeita.`,
			confirmText: 'Excluir permanentemente',
			variant: 'danger'
		});
		if (!ok) return;
		const res = await fetch(`/api/files/${node.id}?permanent=true`, { method: 'DELETE' });
		if (res.ok) {
			toast.success(`"${node.name}" excluído permanentemente do disco.`);
			await loadNodes();
		} else {
			const payload = await res.json().catch(() => ({}));
			toast.error(payload.error || 'Sem permissão para exclusão permanente.');
		}
	}

	async function bulkDeletePermanent(items: StorageNode[]) {
		const ok = await dialog.confirm({
			title: 'Excluir itens selecionados',
			message: `Excluir permanentemente ${items.length} item(ns)? Esta ação não pode ser desfeita.`,
			confirmText: 'Excluir tudo',
			variant: 'danger'
		});
		if (!ok) return;
		for (const n of items) {
			await fetch(`/api/files/${n.id}?permanent=true`, { method: 'DELETE' });
		}
		toast.success(`${items.length} item(ns) excluído(s) do disco.`);
		await loadNodes();
	}

	async function emptyTrash() {
		if (!activeWsId) return;
		const ok = await dialog.confirm({
			title: 'Esvaziar lixeira',
			message: 'Esvaziar toda a lixeira desta workspace e apagar os arquivos permanentemente?',
			confirmText: 'Esvaziar lixeira',
			variant: 'danger'
		});
		if (!ok) return;
		const res = await fetch('/api/files/trash/empty', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ workspaceId: activeWsId })
		});
		if (res.ok) {
			toast.success('Lixeira esvaziada com sucesso!');
			await loadNodes();
		} else {
			const payload = await res.json().catch(() => ({}));
			toast.error(payload.error || 'Sem permissão para esvaziar lixeira.');
		}
	}

	function toggleSort(col: 'name' | 'date' | 'size') {
		if (isMediaView) {
			if (effectiveSortBy === col) {
				mediaSortOverride = { by: col, dir: effectiveSortDir === 'asc' ? 'desc' : 'asc' };
			} else {
				mediaSortOverride = { by: col, dir: col === 'name' ? 'asc' : 'desc' };
			}
			return;
		}
		if (sortBy === col) {
			sortDir = sortDir === 'asc' ? 'desc' : 'asc';
		} else {
			sortBy = col;
			sortDir = col === 'name' ? 'asc' : 'desc';
		}
		persistUiPrefs({ default_sort_by: sortBy, default_sort_dir: sortDir });
	}
</script>

<svelte:window
	onkeydown={(e) => {
		if (e.key === 'Escape') uploadMenuOpen = false;
		handleWindowKeyDown(e);
	}}
	onclick={() => {
		contextMenu = null;
		uploadMenuOpen = false;
	}}
/>

<svelte:head>
	<title>{activeWs ? activeWs.name : 'Arquivos'} — Lizzart Explorer</title>
</svelte:head>

<div
	class="relative flex h-full min-h-0 min-w-0 flex-1 flex-col p-2.5 sm:p-3.5 lg:p-4"
	ondragover={onExternalDragOver}
	ondragleave={(e) => {
		if (e.currentTarget === e.target) externalDragOver = false;
	}}
	ondrop={onExternalDrop}
	role="region"
	aria-label="Explorador de arquivos"
>
	<!-- External Upload Drag Overlay -->
	{#if externalDragOver}
		<div class="pointer-events-none fixed inset-0 z-40 flex flex-col items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
			<div class="flex flex-col items-center rounded-3xl border-2 border-dashed border-accent-400 bg-[#131c2e]/95 px-6 py-8 text-center shadow-2xl sm:px-14 sm:py-12">
				<CloudUpload class="mb-4 h-12 w-12 text-accent-400 sm:h-16 sm:w-16" />
				<h2 class="text-lg font-bold text-white sm:text-xl">Solte seus arquivos aqui</h2>
				<p class="mt-1 text-xs text-slate-300 sm:text-sm">
					Upload retomável em blocos de 8 MB (até 20 MB em rede ultra-estável)
				</p>
			</div>
		</div>
	{/if}

	<input
		bind:this={fileInputEl}
		type="file"
		multiple
		tabindex="-1"
		aria-hidden="true"
		class="sr-only"
		onchange={(e) => {
			const input = e.currentTarget;
			const files = input.files ? Array.from(input.files) : [];
			if (files.length > 0) uploadFiles(files);
			setTimeout(() => {
				input.value = '';
			}, 0);
		}}
	/>

	<input
		bind:this={folderInputEl}
		type="file"
		webkitdirectory
		multiple
		tabindex="-1"
		aria-hidden="true"
		class="sr-only"
		onchange={(e) => {
			const input = e.currentTarget;
			const files = input.files ? Array.from(input.files) : [];
			if (files.length > 0) {
				const structured = files.map((file) => {
					const rel = (file.webkitRelativePath || '').split('/').filter(Boolean);
					return { file, relDir: rel.length > 1 ? rel.slice(0, -1).join('/') : '' };
				});
				uploadStructuredFiles(structured);
			}
			setTimeout(() => {
				input.value = '';
			}, 0);
		}}
	/>

	<!-- No Workspace Connected State -->
	{#if view !== 'shared' && !activeWs}
		<div class="flex flex-1 flex-col items-center justify-center px-4 py-12 text-center">
			<div class="w-full max-w-md rounded-2xl border border-[#1f2d45] bg-[#131c2e] p-6 shadow-2xl sm:p-8">
				<div class="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-accent-500/15 text-accent-400">
					<Layers class="h-7 w-7" />
				</div>
				<h1 class="text-lg font-bold text-white sm:text-xl">Nenhuma Workspace Conectada</h1>
				<p class="mt-2 text-xs leading-relaxed text-slate-400 sm:text-sm">
					{#if data.user.role === 'admin'}
						Contas e Workspaces são independentes. Crie uma workspace com cota dedicada e conecte sua conta (ou sua equipe) pelo Painel Admin.
					{:else}
						Sua conta ainda não foi vinculada a nenhuma workspace. Peça a um administrador para conectá-lo a uma workspace.
					{/if}
				</p>
				<div class="mt-6 flex flex-col justify-center gap-2.5 sm:flex-row">
					{#if data.user.role === 'admin'}
						<a
							href="/admin"
							class="inline-flex items-center justify-center gap-2 rounded-xl bg-accent-600 px-5 py-2.5 text-xs font-semibold text-white shadow-lg shadow-accent-600/25 hover:bg-accent-500"
						>
							<Shield class="h-4 w-4" />
							Gerenciar Workspaces no Admin
						</a>
					{/if}
					<a
						href="/?view=shared"
						class="inline-flex items-center justify-center gap-2 rounded-xl border border-[#233047] bg-[#0e1525] px-4 py-2.5 text-xs font-medium text-slate-200 hover:bg-[#19253c]"
					>
						<Users class="h-4 w-4 text-accent-400" />
						Ver Compartilhados
					</a>
				</div>
			</div>
		</div>
	{:else}
		<!-- Top Header & Actions -->
		<div class="mb-2.5 flex shrink-0 flex-col gap-2 sm:mb-3 md:flex-row md:items-center md:justify-between">
			<div class="relative w-full md:max-w-md">
				<Search class="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-slate-500" />
				<input
					type="text"
					value={searchQuery}
					oninput={(e) => handleSearchInput(e.currentTarget.value)}
					placeholder="Buscar arquivos e pastas..."
					class="w-full rounded-xl border border-[#1f2d45] bg-[#131c2e] py-2.5 pr-9 pl-10 text-sm text-white placeholder-slate-500 outline-none transition focus:border-accent-500 focus:ring-2 focus:ring-accent-500/20"
				/>
				{#if searchQuery}
					<button
						type="button"
						onclick={() => handleSearchInput('')}
						class="absolute top-1/2 right-2.5 -translate-y-1/2 rounded p-1 text-slate-400 hover:text-white"
						aria-label="Limpar busca"
					>
						<X class="h-3.5 w-3.5" />
					</button>
				{/if}
			</div>

			<div class="flex flex-wrap items-center gap-2">
				{#if canWriteHere}
					<div class="relative flex-1 sm:flex-none">
						<button
							type="button"
							onclick={(e) => {
								e.stopPropagation();
								uploadMenuOpen = !uploadMenuOpen;
							}}
							aria-expanded={uploadMenuOpen}
							aria-haspopup="menu"
							class="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-accent-600 px-3.5 py-2 text-xs font-semibold text-white shadow-lg shadow-accent-600/25 transition hover:bg-accent-700 sm:w-auto sm:px-4 sm:text-sm"
						>
							<Upload class="h-4 w-4 shrink-0" />
							<span>Upload</span>
							<ChevronDown class="h-3.5 w-3.5 shrink-0 opacity-80 transition-transform {uploadMenuOpen ? 'rotate-180' : ''}" />
						</button>

						{#if uploadMenuOpen}
							<div
								role="menu"
								onclick={(e) => e.stopPropagation()}
								onkeydown={(e) => e.stopPropagation()}
								tabindex="-1"
								class="absolute right-0 top-full z-50 mt-1.5 w-48 rounded-xl border border-[#2a3b58] bg-[#111929] p-1.5 shadow-2xl"
							>
								<button
									type="button"
									role="menuitem"
									onclick={() => {
										uploadMenuOpen = false;
										fileInputEl?.click();
									}}
									class="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium text-slate-200 transition hover:bg-[#19253c] hover:text-white sm:text-sm"
								>
									<FileUp class="h-4 w-4 shrink-0 text-accent-400" />
									<span>Enviar Arquivo</span>
								</button>
								<button
									type="button"
									role="menuitem"
									onclick={() => {
										uploadMenuOpen = false;
										folderInputEl?.click();
									}}
									class="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium text-slate-200 transition hover:bg-[#19253c] hover:text-white sm:text-sm"
								>
									<FolderOpen class="h-4 w-4 shrink-0 text-accent-400" />
									<span>Enviar Pasta</span>
								</button>
							</div>
						{/if}
					</div>
				{/if}

				{#if view === 'trash' && nodes.length > 0 && currentPermission === 'owner'}
					<button
						type="button"
						onclick={emptyTrash}
						class="inline-flex flex-1 items-center justify-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/15 px-3 py-2.5 text-xs font-semibold text-rose-200 transition hover:bg-rose-500/25 sm:flex-none sm:text-sm"
					>
						<Trash2 class="h-4 w-4 shrink-0" />
						Esvaziar Lixeira
					</button>
				{/if}

				<div class="ml-auto flex shrink-0 items-center rounded-xl border border-[#1f2d45] bg-[#131c2e] p-1">
					<button
						type="button"
						onclick={() => setDisplayMode('grid')}
						class="rounded-lg p-1.5 transition {displayMode === 'grid'
							? 'bg-[#22304c] text-accent-300'
							: 'text-slate-400 hover:text-slate-200'}"
						title="Visualização em Grade"
						aria-label="Grade"
					>
						<LayoutGrid class="h-4 w-4" />
					</button>
					<button
						type="button"
						onclick={() => setDisplayMode('list')}
						class="rounded-lg p-1.5 transition {displayMode === 'list'
							? 'bg-[#22304c] text-accent-300'
							: 'text-slate-400 hover:text-slate-200'}"
						title="Visualização em Lista"
						aria-label="Lista"
					>
						<List class="h-4 w-4" />
					</button>
				</div>
			</div>
		</div>

		<!-- Breadcrumbs & Sort Bar -->
		<div class="mb-2.5 flex shrink-0 flex-col gap-2 border-b border-[#1a253a] pb-2.5 sm:mb-3 sm:flex-row sm:items-center sm:justify-between">
			<div class="no-scrollbar flex min-h-8 items-center gap-1 overflow-x-auto text-xs whitespace-nowrap sm:text-sm">
				{#each breadcrumbs as crumb, idx (crumb.id ?? 'root-' + idx)}
					{#if idx > 0}
						<ChevronRight class="h-3.5 w-3.5 shrink-0 text-slate-600" />
					{/if}
					<button
						type="button"
						onclick={() => openFolder(crumb.id)}
						ondragover={(e) => onCrumbDragOver(e, idx, crumb)}
						ondragleave={() => {
							if (dropHoverCrumbIdx === idx) dropHoverCrumbIdx = null;
						}}
						ondrop={(e) => onCrumbDrop(e, crumb)}
						class="shrink-0 rounded-lg px-2 py-1 font-medium transition {dropHoverCrumbIdx === idx
							? 'bg-accent-500/25 text-white ring-2 ring-accent-400'
							: idx === breadcrumbs.length - 1
								? 'text-white'
								: 'text-slate-400 hover:bg-[#131c2e] hover:text-slate-200'}"
					>
						{crumb.name}
					</button>
				{/each}
			</div>

			<div class="flex shrink-0 items-center gap-1 text-xs text-slate-400">
				<span class="hidden sm:inline">Ordenar:</span>
				<button
					type="button"
					onclick={() => toggleSort('name')}
					class="inline-flex items-center gap-1 rounded-lg px-2 py-1 transition {effectiveSortBy === 'name'
						? 'bg-[#19253c] text-accent-300'
						: 'hover:bg-[#131c2e] hover:text-slate-200'}"
				>
					Nome <ArrowUpDown class="h-3 w-3" />
				</button>
				<button
					type="button"
					onclick={() => toggleSort('date')}
					class="inline-flex items-center gap-1 rounded-lg px-2 py-1 transition {effectiveSortBy === 'date'
						? 'bg-[#19253c] text-accent-300'
						: 'hover:bg-[#131c2e] hover:text-slate-200'}"
				>
					Data <ArrowUpDown class="h-3 w-3" />
				</button>
				<button
					type="button"
					onclick={() => toggleSort('size')}
					class="inline-flex items-center gap-1 rounded-lg px-2 py-1 transition {effectiveSortBy === 'size'
						? 'bg-[#19253c] text-accent-300'
						: 'hover:bg-[#131c2e] hover:text-slate-200'}"
				>
					Tamanho <ArrowUpDown class="h-3 w-3" />
				</button>
			</div>
		</div>

		{#if selectedIds.size > 0 && (selectionMode || selectedIds.size > 1)}
			<div
				class="mb-2 flex shrink-0 items-center gap-1.5 rounded-xl border border-accent-500/30 bg-accent-500/10 px-1.5 py-1 text-xs"
				role="toolbar"
				aria-label="Itens selecionados"
			>
				<button
					type="button"
					onclick={clearSelection}
					class="inline-flex min-h-9 min-w-9 items-center justify-center rounded-lg text-slate-300 hover:bg-[#19253c] hover:text-white"
					aria-label="Limpar seleção"
					title="Limpar seleção (Esc)"
				>
					<X class="h-4 w-4" />
				</button>
				<span class="font-semibold text-accent-200">
					{selectedIds.size} {selectedIds.size === 1 ? 'selecionado' : 'selecionados'}
				</span>
				<div class="ml-auto flex items-center gap-1">
					{#if selectedIds.size < nodes.length}
						<button
							type="button"
							onclick={selectAllVisible}
							class="inline-flex min-h-9 items-center gap-1.5 rounded-lg px-2.5 text-slate-200 hover:bg-[#19253c]"
						>
							<CheckSquare class="h-3.5 w-3.5" />
							<span class="hidden sm:inline">Selecionar tudo</span>
							<span class="sm:hidden">Tudo</span>
						</button>
					{/if}
					{#if selectedNodes.length > 0}
						<button
							type="button"
							onclick={(e) => openMenuFromButton(e, selectedNodes[0])}
							class="inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-accent-600 px-3 font-semibold text-white hover:bg-accent-500"
						>
							<MoreVertical class="h-3.5 w-3.5" /> Ações
						</button>
					{/if}
				</div>
			</div>
		{/if}

		<!-- BOUNDED CONTENT AREA (wrapped so the Google Photos timeline rail stays pinned inside) -->
		<div class="relative flex min-h-0 min-w-0 flex-1">
		<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
		<div
			bind:this={contentAreaEl}
			onmousedown={onContentMouseDown}
			oncontextmenu={(e) => openContextMenu(e, null)}
			role="region"
			aria-label="Área de conteúdo dos arquivos"
			class="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden overflow-y-auto rounded-2xl {useMediaTimeline
				? 'lizzart-timeline-scroll pr-0'
				: 'pr-1'}"
		>
			{#if marquee && marqueeBounds}
				{@const rectL = Math.min(marquee.startX, marquee.curX)}
				{@const rectT = Math.min(marquee.startY, marquee.curY)}
				{@const rectW = Math.abs(marquee.curX - marquee.startX)}
				{@const rectH = Math.abs(marquee.curY - marquee.startY)}
				{#if rectW > 3 || rectH > 3}
					<div
						class="pointer-events-none fixed z-30 rounded border border-accent-400 bg-accent-500/20"
						style="left: {marqueeBounds.left + rectL}px; top: {marqueeBounds.top + rectT}px; width: {rectW}px; height: {rectH}px;"
					></div>
				{/if}
			{/if}

			{#if loading}
				<div class="pointer-events-none absolute inset-x-0 top-0 z-20 h-0.5 overflow-hidden bg-accent-500/20">
					<div class="h-full w-1/3 animate-pulse rounded-full bg-accent-400"></div>
				</div>
			{/if}

			{#if !hasLoadedOnce && loading}
				<div class="flex flex-1 items-center justify-center py-14 text-xs text-slate-400">
					Carregando...
				</div>
			{:else if view === 'audio' && !debouncedSearch && activeWsId}
				<AudioPlaylistsView
					workspaceId={activeWsId}
					allAudios={nodes}
					canWrite={currentPermission === 'owner' || currentPermission === 'editor'}
					onOpenContextMenu={openContextMenu}
					onAddNodeToPlaylist={(n) => (playlistNodes = [n])}
				/>
			{:else if nodes.length === 0}
				<div class="flex flex-1 flex-col items-center justify-center rounded-2xl border border-dashed border-[#233047] bg-[#0e1525]/50 px-4 py-14 text-center sm:py-20">
					<div class="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-[#131c2e] text-slate-500 sm:h-16 sm:w-16">
						<FolderOpen class="h-7 w-7 sm:h-8 sm:w-8" />
					</div>
					<h3 class="text-base font-semibold text-white">
						{#if debouncedSearch}
							Nenhum resultado para "{debouncedSearch}"
						{:else if view === 'photos'}
							Nenhuma foto encontrada
						{:else if view === 'videos'}
							Nenhum vídeo encontrado
						{:else if view === 'audio'}
							Nenhum áudio encontrado
						{:else if view === 'trash'}
							A lixeira desta workspace está vazia
						{:else if view === 'starred'}
							Nenhum item favoritado ainda
						{:else if view === 'shared'}
							Nada compartilhado com você ainda
						{:else}
							Esta pasta está vazia
						{/if}
					</h3>
					<p class="mt-1 max-w-sm text-xs text-slate-400">
						{#if canWriteHere}
							Arraste arquivos para cá ou clique em "Upload" (blocos retomáveis de 8 MB até 20 MB em rede ultra-estável).
						{:else}
							Os itens aparecerão aqui assim que estiverem disponíveis.
						{/if}
					</p>
					{#if canWriteHere}
						<div class="mt-5 flex flex-wrap justify-center gap-2.5">
							<button
								type="button"
								onclick={() => fileInputEl?.click()}
								class="inline-flex items-center gap-2 rounded-xl bg-accent-600 px-4 py-2 text-xs font-semibold text-white hover:bg-accent-500"
							>
								<Upload class="h-3.5 w-3.5" />
								Fazer Upload
							</button>
							<button
								type="button"
								onclick={() => {
									newFolderName = '';
									showNewFolderModal = true;
								}}
								class="inline-flex items-center gap-2 rounded-xl border border-[#233047] bg-[#131c2e] px-4 py-2 text-xs font-medium text-slate-200 hover:bg-[#1b273e]"
							>
								<FolderPlus class="h-3.5 w-3.5 text-accent-400" />
								Nova Pasta
							</button>
						</div>
					{/if}
				</div>
			{:else if useMediaTimeline && mediaTimeline}
				<MediaTimelineGrid
					timeline={mediaTimeline}
					{visibleCount}
					{selectedIds}
					mediaKind={view === 'videos' ? 'videos' : 'photos'}
					onNodeClick={handleNodeClick}
					onNodeDoubleClick={handleNodeDoubleClick}
					onNodeContextMenu={openContextMenu}
					onNodeDragStart={onNodeDragStart}
					onNodeDragEnd={onNodeDragEnd}
					onToggleStar={toggleStar}
					onOpenMenuButton={openMenuFromButton}
					onToggleSelectDay={toggleSelectDay}
				/>
			{:else if displayMode === 'grid'}
				<div class="lizzart-files-grid grid grid-cols-2 gap-2.5 pb-6 sm:gap-3">
					{#each visibleNodes as node (node.id)}
						{@const isSelected = selectedIds.has(node.id)}
						{@const isDragging = dragStore.draggingIds.has(node.id)}
						{@const isDropTarget = dropHoverFolderId === node.id}
						{@const cat =
							node.type === 'file'
								? getFileCategory('file', node.mime_type, node.name)
								: 'folder'}
						{@const hasVisualThumb =
							node.type === 'file' &&
							!node.is_trashed &&
							(cat === 'image' || cat === 'video')}
						<div
							data-node-id={node.id}
							draggable={!coarsePointer && !node.is_trashed && (node.permission === 'owner' || node.permission === 'editor')}
							ondragstart={(e) => onNodeDragStart(e, node)}
							ondragend={onNodeDragEnd}
							ondragover={(e) => onFolderDragOver(e, node)}
							ondragleave={(e) => {
								if (
									dropHoverFolderId === node.id &&
									!e.currentTarget.contains(e.relatedTarget as Node | null)
								) {
									dropHoverFolderId = null;
								}
							}}
							ondrop={(e) => onFolderDrop(e, node)}
							onclick={(e) => handleNodeClick(node, e)}
							ondblclick={() => handleNodeDoubleClick(node)}
							oncontextmenu={(e) => openContextMenu(e, node)}
							onpointerdown={(e) => onNodePointerDown(e, node)}
							onpointermove={onNodePointerMove}
							onpointerup={cancelLongPress}
							onpointercancel={cancelLongPress}
							onpointerleave={cancelLongPress}
							role="button"
							tabindex="0"
							onkeydown={(e) => {
								if (e.key === 'Enter') handleNodeDoubleClick(node);
							}}
							class="lizzart-grid-card group flex min-w-0 flex-col [-webkit-touch-callout:none] overflow-hidden rounded-2xl border transition-colors {isDragging
								? 'opacity-45'
								: ''} {isDropTarget
								? 'scale-[1.02] border-accent-400 bg-accent-500/20 shadow-2xl ring-2 ring-accent-400'
								: isSelected
									? 'border-accent-400 bg-[#18273e] shadow-xl ring-2 ring-accent-500/35'
									: 'border-[#1f2d45] bg-[#131c2e] hover:border-accent-500/40 hover:bg-[#172238]'}"
						>
							<!-- Uniform Square Thumbnail Area (1:1 aspect-square for all cards: Videos, Photos, Folders & Files) -->
							<div class="relative flex aspect-square w-full items-center justify-center overflow-hidden bg-[#0e1525]">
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
									<FileIcon type={node.type} mime={node.mime_type} name={node.name} size="lg" />
								{/if}

								{#if isDropTarget}
									<div class="pointer-events-none absolute inset-0 flex items-center justify-center bg-accent-600/25 text-xs font-semibold text-white backdrop-blur-[1px]">
										Soltar aqui
									</div>
								{/if}

								{#if isSelected}
									<div class="absolute top-2 left-2 flex h-5 w-5 items-center justify-center rounded-md bg-accent-500 text-white shadow">
										<Check class="h-3.5 w-3.5" />
									</div>
								{:else}
									<div class="absolute top-2 left-2 flex max-w-[70%] flex-wrap items-center gap-1">
										{#if node.permission && node.permission !== 'owner'}
											<span class="rounded-md bg-black/70 px-1.5 py-0.5 text-[10px] font-semibold text-accent-300">
												{node.permission === 'editor' ? 'Editor' : 'Leitor'}
											</span>
										{/if}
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

								{#if !node.is_trashed}
									<button
										type="button"
										onclick={(e) => {
											e.stopPropagation();
											toggleStar(node);
										}}
										class="group/star absolute top-0.5 right-0.5 flex min-h-11 min-w-11 items-center justify-center rounded-xl"
										title={node.is_starred ? 'Remover dos favoritos' : 'Favoritar'}
										aria-label={node.is_starred ? 'Remover dos favoritos' : 'Favoritar'}
									>
										<span class="rounded-lg bg-black/55 p-1.5 transition group-hover/star:bg-black/80">
											<Star
												class="h-3.5 w-3.5 {node.is_starred
													? 'fill-amber-400 text-amber-400'
													: 'text-slate-300'}"
											/>
										</span>
									</button>
								{/if}
							</div>

							<div class="flex min-w-0 flex-1 flex-col justify-between p-2 sm:p-2.5">
								<div class="flex min-w-0 items-start justify-between gap-1">
									<div class="min-w-0 flex-1">
										<p class="truncate text-xs font-semibold text-white" title={node.name}>
											{node.name}
										</p>
										<p class="mt-0.5 truncate text-[10px] text-slate-400">
											{node.type === 'folder' ? 'Pasta' : formatBytes(node.size_bytes)}
											<span class="hidden sm:inline"> • {formatDate(node.updated_at)}</span>
										</p>
										{#if view === 'shared' && node.workspace_name}
											<p class="mt-0.5 truncate text-[10px] text-slate-500">{node.workspace_name}</p>
										{/if}
									</div>
									<button
										type="button"
										onclick={(e) => openMenuFromButton(e, node)}
										class="-mr-1 shrink-0 rounded-lg p-1.5 text-slate-400 hover:bg-[#22304c] hover:text-white"
										aria-label="Opções de {node.name}"
									>
										<MoreVertical class="h-4 w-4" />
									</button>
								</div>
							</div>
						</div>
					{/each}
				</div>
			{:else}
				<!-- RESPONSIVE LIST VIEW -->
				<div class="w-full overflow-x-auto rounded-2xl border border-[#1f2d45] bg-[#131c2e]">
					<table class="w-full table-fixed text-left text-sm sm:table-auto">
						<thead class="border-b border-[#1f2d45] bg-[#0e1525] text-xs uppercase tracking-wider text-slate-400">
							<tr>
								<th class="w-auto px-3 py-3 sm:px-4">Nome</th>
								<th class="w-20 px-2 py-3 sm:w-auto sm:px-3">Tam.</th>
								<th class="hidden px-4 py-3 md:table-cell">Modificado</th>
								<th class="w-14 px-2 py-3 text-right sm:w-auto sm:px-4">Ações</th>
							</tr>
						</thead>
						<tbody class="divide-y divide-[#1a253a]">
							{#each visibleNodes as node (node.id)}
								{@const isSelected = selectedIds.has(node.id)}
								{@const isDragging = dragStore.draggingIds.has(node.id)}
								{@const isDropTarget = dropHoverFolderId === node.id}
								<tr
									data-node-id={node.id}
									draggable={!coarsePointer && !node.is_trashed && (node.permission === 'owner' || node.permission === 'editor')}
									ondragstart={(e) => onNodeDragStart(e, node)}
									ondragend={onNodeDragEnd}
									ondragover={(e) => onFolderDragOver(e, node)}
									ondragleave={(e) => {
										if (
											dropHoverFolderId === node.id &&
											!e.currentTarget.contains(e.relatedTarget as Node | null)
										) {
											dropHoverFolderId = null;
										}
									}}
									ondrop={(e) => onFolderDrop(e, node)}
									onclick={(e) => handleNodeClick(node, e)}
									ondblclick={() => handleNodeDoubleClick(node)}
									oncontextmenu={(e) => openContextMenu(e, node)}
									onpointerdown={(e) => onNodePointerDown(e, node)}
									onpointermove={onNodePointerMove}
									onpointerup={cancelLongPress}
									onpointercancel={cancelLongPress}
									onpointerleave={cancelLongPress}
									class="lizzart-list-row transition-colors [-webkit-touch-callout:none] {isDragging ? 'opacity-45' : ''} {isDropTarget
										? 'bg-accent-500/25 ring-1 ring-inset ring-accent-400'
										: isSelected
											? 'bg-accent-500/15'
											: 'hover:bg-[#19243a]'}"
								>
									<td class="px-3 py-3 sm:px-4">
										<div class="flex min-w-0 items-center gap-2.5">
											<FileIcon type={node.type} mime={node.mime_type} name={node.name} size="md" />
											<div class="min-w-0 flex-1">
												<span class="block truncate text-xs font-medium text-white sm:text-sm">{node.name}</span>
											</div>
											{#if node.is_starred}
												<Star class="h-3 w-3 shrink-0 fill-amber-400 text-amber-400" />
											{/if}
										</div>
									</td>
									<td class="whitespace-nowrap px-2 py-3 font-mono text-[11px] text-slate-400 sm:px-3 sm:text-xs">
										{node.type === 'folder' ? '—' : formatBytes(node.size_bytes)}
									</td>
									<td class="hidden whitespace-nowrap px-4 py-3 text-xs text-slate-400 md:table-cell">
										{formatDate(node.updated_at)}
									</td>
									<td class="px-2 py-3 sm:px-4">
										<div class="flex items-center justify-end gap-1">
											{#if !node.is_trashed && node.type === 'file'}
												<button type="button" onclick={(e) => { e.stopPropagation(); previewNode = node; }} class="hidden rounded-lg p-1.5 text-slate-400 hover:bg-[#22304c] hover:text-white sm:inline-flex" title="Visualizar"><Eye class="h-4 w-4" /></button>
												<button type="button" onclick={(e) => { e.stopPropagation(); downloadNode(node); }} class="hidden rounded-lg p-1.5 text-slate-400 hover:bg-[#22304c] hover:text-white sm:inline-flex" title="Baixar"><Download class="h-4 w-4" /></button>
											{/if}
											<button
												type="button"
												onclick={(e) => openMenuFromButton(e, node)}
												class="rounded-lg p-1.5 text-slate-400 hover:bg-[#22304c] hover:text-white"
												aria-label="Opções"
											>
												<MoreVertical class="h-4 w-4" />
											</button>
										</div>
									</td>
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
			{/if}

			{#if hasMoreNodes}
				<div
					bind:this={loadMoreSentinelEl}
					class="flex shrink-0 items-center justify-center py-4 text-xs text-slate-500"
				>
					Carregando mais itens ({visibleNodes.length} de {nodes.length})...
				</div>
			{/if}
		</div>

		{#if useMediaTimeline && mediaTimeline && nodes.length > 0}
			<MediaTimelineScrubber
				timeline={mediaTimeline}
				{visibleCount}
				scrollContainer={contentAreaEl}
				onEnsureVisible={(minCount) => {
					visibleCount = Math.min(nodes.length, Math.max(visibleCount, minCount));
				}}
			/>
		{/if}
		</div>
	{/if}
</div>

<!-- CUSTOM CONTEXT MENU (Mobile Bottom Sheet on <640px, Floating Clamped Menu on Desktop!) -->
{#if contextMenu}
	{@const tNode = contextMenu.targetNode}
	{@const isMulti = selectedNodes.length > 1 && (!tNode || selectedIds.has(tNode.id))}

	<!-- Mobile backdrop -->
	<button
		type="button"
		onclick={() => (contextMenu = null)}
		class="fixed inset-0 z-[75] bg-black/60 sm:hidden"
		aria-label="Fechar menu de opções"
	></button>

	<div
		onclick={(e) => e.stopPropagation()}
		onkeydown={(e) => {
			if (e.key === 'Escape') contextMenu = null;
		}}
		oncontextmenu={(e) => e.preventDefault()}
		role="menu"
		tabindex="-1"
		class="fixed inset-x-0 bottom-0 z-[80] max-h-[75dvh] overflow-y-auto rounded-t-2xl border-t border-[#2a3b58] bg-[#111929]/98 py-2 pb-safe text-sm shadow-2xl backdrop-blur-xl sm:inset-auto sm:w-58 sm:max-h-[calc(100dvh-16px)] sm:rounded-xl sm:border sm:py-1.5 sm:text-xs"
		style="--ctx-x: {contextMenu.x}px; --ctx-y: {contextMenu.y}px;"
	>
		<!-- Mobile handle -->
		<div class="mx-auto mb-2 h-1 w-10 rounded-full bg-slate-600/70 sm:hidden"></div>

		{#if isMulti}
			<div class="border-b border-[#1f2d45] px-4 py-2 text-xs font-semibold text-accent-300 sm:px-3 sm:py-1.5 sm:text-[11px]">
				{selectedNodes.length} itens selecionados
			</div>
			{#if view === 'trash'}
				<button type="button" onclick={() => runMenuAction((_, m) => bulkRestore(m))} class="flex w-full items-center gap-3 px-4 py-3 text-left text-slate-200 hover:bg-accent-500/20 hover:text-white sm:gap-2.5 sm:px-3 sm:py-2">
					<RotateCcw class="h-4 w-4 text-accent-400 sm:h-3.5 sm:w-3.5" /> Restaurar selecionados
				</button>
				{#if currentPermission === 'owner'}
					<button type="button" onclick={() => runMenuAction((_, m) => bulkDeletePermanent(m))} class="flex w-full items-center gap-3 px-4 py-3 text-left text-rose-300 hover:bg-rose-500/20 sm:gap-2.5 sm:px-3 sm:py-2">
						<Trash2 class="h-4 w-4 sm:h-3.5 sm:w-3.5" /> Excluir permanentemente
					</button>
				{/if}
			{:else}
				<button type="button" onclick={() => runMenuAction((_, m) => bulkDownload(m))} class="flex w-full items-center gap-3 px-4 py-3 text-left text-slate-200 hover:bg-accent-500/20 hover:text-white sm:gap-2.5 sm:px-3 sm:py-2">
					<Download class="h-4 w-4 text-accent-400 sm:h-3.5 sm:w-3.5" /> Baixar selecionados
				</button>
				{#if selectedNodes.every((n) => n.permission === 'owner' || n.permission === 'editor')}
					{@const mediaSelection = selectedNodes.filter((n) => isMediaNode(n))}
					{#if mediaSelection.length > 0 && activeWsId}
						<button type="button" onclick={() => runMenuAction((_, m) => (albumNodes = m.filter((n) => isMediaNode(n))))} class="flex w-full items-center gap-3 px-4 py-3 text-left text-slate-200 hover:bg-accent-500/20 hover:text-white sm:gap-2.5 sm:px-3 sm:py-2">
							<Images class="h-4 w-4 text-accent-400 sm:h-3.5 sm:w-3.5" /> Adicionar ao álbum...
						</button>
					{/if}
					{@const audioSelection = selectedNodes.filter((n) => isAudioNode(n))}
					{#if audioSelection.length > 0 && activeWsId}
						<button type="button" onclick={() => runMenuAction((_, m) => (playlistNodes = m.filter((n) => isAudioNode(n))))} class="flex w-full items-center gap-3 px-4 py-3 text-left text-slate-200 hover:bg-accent-500/20 hover:text-white sm:gap-2.5 sm:px-3 sm:py-2">
							<ListMusic class="h-4 w-4 text-accent-400 sm:h-3.5 sm:w-3.5" /> Adicionar à playlist...
						</button>
					{/if}
					<button type="button" onclick={() => runMenuAction((_, m) => (moveNodes = m))} class="flex w-full items-center gap-3 px-4 py-3 text-left text-slate-200 hover:bg-accent-500/20 hover:text-white sm:gap-2.5 sm:px-3 sm:py-2">
						<FolderInput class="h-4 w-4 text-slate-400 sm:h-3.5 sm:w-3.5" /> Mover selecionados
					</button>
					<div class="my-1 border-t border-[#1f2d45]"></div>
					<button type="button" onclick={() => runMenuAction((_, m) => bulkTrash(m))} class="flex w-full items-center gap-3 px-4 py-3 text-left text-rose-300 hover:bg-rose-500/20 sm:gap-2.5 sm:px-3 sm:py-2">
						<Trash2 class="h-4 w-4 sm:h-3.5 sm:w-3.5" /> Mover para lixeira
					</button>
				{/if}
			{/if}
		{:else if tNode}
			<div class="truncate border-b border-[#1f2d45] px-4 py-2 text-xs font-semibold text-slate-300 sm:px-3 sm:py-1.5 sm:text-[11px] sm:text-slate-400">
				{tNode.name}
			</div>
			{#if tNode.is_trashed}
				<button type="button" onclick={() => runMenuAction((n) => n && restoreNode(n))} class="flex w-full items-center gap-3 px-4 py-3 text-left text-slate-200 hover:bg-accent-500/20 hover:text-white sm:gap-2.5 sm:px-3 sm:py-2">
					<RotateCcw class="h-4 w-4 text-accent-400 sm:h-3.5 sm:w-3.5" /> Restaurar
				</button>
				{#if tNode.permission === 'owner'}
					<button type="button" onclick={() => runMenuAction((n) => n && deletePermanent(n))} class="flex w-full items-center gap-3 px-4 py-3 text-left text-rose-300 hover:bg-rose-500/20 sm:gap-2.5 sm:px-3 sm:py-2">
						<Trash2 class="h-4 w-4 sm:h-3.5 sm:w-3.5" /> Excluir permanentemente
					</button>
				{/if}
			{:else}
				{#if tNode.type === 'folder'}
					<button type="button" onclick={() => runMenuAction((n) => n && openFolder(n.id))} class="flex w-full items-center gap-3 px-4 py-3 text-left text-slate-200 hover:bg-accent-500/20 hover:text-white sm:gap-2.5 sm:px-3 sm:py-2">
						<FolderOpen class="h-4 w-4 text-accent-400 sm:h-3.5 sm:w-3.5" /> Abrir pasta
					</button>
				{:else}
					<button type="button" onclick={() => runMenuAction((n) => n && (previewNode = n))} class="flex w-full items-center gap-3 px-4 py-3 text-left text-slate-200 hover:bg-accent-500/20 hover:text-white sm:gap-2.5 sm:px-3 sm:py-2">
						<Eye class="h-4 w-4 text-accent-400 sm:h-3.5 sm:w-3.5" /> Visualizar / Reproduzir
					</button>
					{#if canCropNode(tNode)}
						<button type="button" onclick={() => runMenuAction((n) => n && (cropNode = n))} class="flex w-full items-center gap-3 px-4 py-3 text-left text-slate-200 hover:bg-accent-500/20 hover:text-white sm:gap-2.5 sm:px-3 sm:py-2">
							<Crop class="h-4 w-4 text-accent-400 sm:h-3.5 sm:w-3.5" /> Recortar bordas
						</button>
					{/if}
					<button type="button" onclick={() => runMenuAction((n) => n && downloadNode(n))} class="flex w-full items-center gap-3 px-4 py-3 text-left text-slate-200 hover:bg-accent-500/20 hover:text-white sm:gap-2.5 sm:px-3 sm:py-2">
						<Download class="h-4 w-4 text-slate-400 sm:h-3.5 sm:w-3.5" /> Baixar (retomável)
					</button>
				{/if}

				{#if tNode.permission === 'owner'}
					<button type="button" onclick={() => runMenuAction((n) => n && (shareNode = n))} class="flex w-full items-center gap-3 px-4 py-3 text-left text-slate-200 hover:bg-accent-500/20 hover:text-white sm:gap-2.5 sm:px-3 sm:py-2">
						<Share2 class="h-4 w-4 text-accent-400 sm:h-3.5 sm:w-3.5" /> Compartilhar
					</button>
				{/if}

				<button type="button" onclick={() => runMenuAction((n) => n && toggleStar(n))} class="flex w-full items-center gap-3 px-4 py-3 text-left text-slate-200 hover:bg-accent-500/20 hover:text-white sm:gap-2.5 sm:px-3 sm:py-2">
					<Star class="h-4 w-4 sm:h-3.5 sm:w-3.5 {tNode.is_starred ? 'fill-amber-400 text-amber-400' : 'text-slate-400'}" />
					{tNode.is_starred ? 'Remover dos favoritos' : 'Favoritar'}
				</button>

				{#if tNode.permission === 'owner' || tNode.permission === 'editor'}
					{#if isMediaNode(tNode) && activeWsId}
						<button type="button" onclick={() => runMenuAction((n) => n && (albumNodes = [n]))} class="flex w-full items-center gap-3 px-4 py-3 text-left text-slate-200 hover:bg-accent-500/20 hover:text-white sm:gap-2.5 sm:px-3 sm:py-2">
							<Images class="h-4 w-4 text-accent-400 sm:h-3.5 sm:w-3.5" /> Adicionar ao álbum...
						</button>
					{/if}
					{#if isAudioNode(tNode) && activeWsId}
						<button type="button" onclick={() => runMenuAction((n) => n && (playlistNodes = [n]))} class="flex w-full items-center gap-3 px-4 py-3 text-left text-slate-200 hover:bg-accent-500/20 hover:text-white sm:gap-2.5 sm:px-3 sm:py-2">
							<ListMusic class="h-4 w-4 text-accent-400 sm:h-3.5 sm:w-3.5" /> Adicionar à playlist...
						</button>
					{/if}
					<button type="button" onclick={() => runMenuAction((n) => n && (moveNodes = [n]))} class="flex w-full items-center gap-3 px-4 py-3 text-left text-slate-200 hover:bg-accent-500/20 hover:text-white sm:gap-2.5 sm:px-3 sm:py-2">
						<FolderInput class="h-4 w-4 text-slate-400 sm:h-3.5 sm:w-3.5" /> Mover para...
					</button>
				{/if}

				{#if tNode.type === 'file' && (tNode.permission === 'owner' || tNode.permission === 'editor')}
					<button type="button" onclick={() => runMenuAction((n) => n && copyFile(n))} class="flex w-full items-center gap-3 px-4 py-3 text-left text-slate-200 hover:bg-accent-500/20 hover:text-white sm:gap-2.5 sm:px-3 sm:py-2">
						<Copy class="h-4 w-4 text-slate-400 sm:h-3.5 sm:w-3.5" /> Duplicar
					</button>
				{/if}

				{#if tNode.permission === 'owner' || tNode.permission === 'editor'}
					<button
						type="button"
						onclick={() =>
							runMenuAction((n) => {
								if (!n) return;
								renameNode = n;
								renameValue = n.name;
							})}
						class="flex w-full items-center gap-3 px-4 py-3 text-left text-slate-200 hover:bg-accent-500/20 hover:text-white sm:gap-2.5 sm:px-3 sm:py-2"
					>
						<Pencil class="h-4 w-4 text-slate-400 sm:h-3.5 sm:w-3.5" /> Renomear
					</button>
					<div class="my-1 border-t border-[#1f2d45]"></div>
					<button type="button" onclick={() => runMenuAction((n) => n && trashNode(n))} class="flex w-full items-center gap-3 px-4 py-3 text-left text-rose-300 hover:bg-rose-500/20 sm:gap-2.5 sm:px-3 sm:py-2">
						<Trash2 class="h-4 w-4 sm:h-3.5 sm:w-3.5" /> Mover para lixeira
					</button>
				{/if}
			{/if}
		{:else}
			{#if canWriteHere}
				<button type="button" onclick={() => runMenuAction(() => fileInputEl?.click())} class="flex w-full items-center gap-3 px-4 py-3 text-left text-slate-200 hover:bg-accent-500/20 hover:text-white sm:gap-2.5 sm:px-3 sm:py-2">
					<Upload class="h-4 w-4 text-accent-400 sm:h-3.5 sm:w-3.5" /> Fazer upload de arquivos
				</button>
				<button
					type="button"
					onclick={() =>
						runMenuAction(() => {
							newFolderName = '';
							showNewFolderModal = true;
						})}
					class="flex w-full items-center gap-3 px-4 py-3 text-left text-slate-200 hover:bg-accent-500/20 hover:text-white sm:gap-2.5 sm:px-3 sm:py-2"
				>
					<FolderPlus class="h-4 w-4 text-accent-400 sm:h-3.5 sm:w-3.5" /> Nova pasta
				</button>
				<div class="my-1 border-t border-[#1f2d45]"></div>
			{/if}
			<button type="button" onclick={() => runMenuAction(() => (selectedIds = new Set(nodes.map((n) => n.id))))} class="flex w-full items-center gap-3 px-4 py-3 text-left text-slate-200 hover:bg-accent-500/20 hover:text-white sm:gap-2.5 sm:px-3 sm:py-2">
				<CheckSquare class="h-4 w-4 text-slate-400 sm:h-3.5 sm:w-3.5" /> Selecionar tudo
			</button>
			<button type="button" onclick={() => runMenuAction(() => setDisplayMode(displayMode === 'grid' ? 'list' : 'grid'))} class="flex w-full items-center gap-3 px-4 py-3 text-left text-slate-200 hover:bg-accent-500/20 hover:text-white sm:gap-2.5 sm:px-3 sm:py-2">
				{#if displayMode === 'grid'}
					<List class="h-4 w-4 text-slate-400 sm:h-3.5 sm:w-3.5" /> Mudar para Lista
				{:else}
					<LayoutGrid class="h-4 w-4 text-slate-400 sm:h-3.5 sm:w-3.5" /> Mudar para Grade
				{/if}
			</button>
			<button type="button" onclick={() => runMenuAction(() => loadNodes())} class="flex w-full items-center gap-3 px-4 py-3 text-left text-slate-200 hover:bg-accent-500/20 hover:text-white sm:gap-2.5 sm:px-3 sm:py-2">
				<RefreshCw class="h-4 w-4 text-slate-400 sm:h-3.5 sm:w-3.5" /> Atualizar pasta
			</button>
		{/if}
	</div>
{/if}

<style>
	.lizzart-grid-card {
		content-visibility: auto;
		contain-intrinsic-size: auto 205px;
		contain: layout style paint;
	}

	.lizzart-list-row {
		content-visibility: auto;
		contain-intrinsic-size: auto 56px;
	}

	@media (min-width: 640px) {
		.lizzart-files-grid {
			grid-template-columns: repeat(auto-fill, minmax(152px, 168px));
		}
		.lizzart-timeline-scroll::-webkit-scrollbar {
			display: none;
		}
		.lizzart-timeline-scroll {
			-ms-overflow-style: none;
			scrollbar-width: none;
		}
		[role='menu'] {
			left: var(--ctx-x);
			top: var(--ctx-y);
		}
	}
</style>

<!-- New Folder Modal -->
{#if showNewFolderModal}
	<div class="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
		<form
			onsubmit={createFolder}
			class="w-full max-w-sm rounded-2xl border border-[#233047] bg-[#131c2e] p-5 shadow-2xl"
		>
			<h3 class="mb-3 text-base font-semibold text-white">Nova Pasta</h3>
			<input
				type="text"
				required
				bind:value={newFolderName}
				placeholder="Nome da pasta..."
				class="w-full rounded-xl border border-[#233047] bg-[#0b101b] px-3.5 py-2.5 text-sm text-white outline-none focus:border-accent-500"
			/>
			<div class="mt-4 flex justify-end gap-2">
				<button type="button" onclick={() => (showNewFolderModal = false)} class="rounded-xl border border-[#233047] px-4 py-2 text-xs font-medium text-slate-300 hover:bg-[#19253b]">Cancelar</button>
				<button type="submit" class="rounded-xl bg-accent-600 px-4 py-2 text-xs font-semibold text-white hover:bg-accent-500">Criar Pasta</button>
			</div>
		</form>
	</div>
{/if}

<!-- Rename Modal -->
{#if renameNode}
	<div class="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
		<form
			onsubmit={submitRename}
			class="w-full max-w-sm rounded-2xl border border-[#233047] bg-[#131c2e] p-5 shadow-2xl"
		>
			<h3 class="mb-3 text-base font-semibold text-white">Renomear</h3>
			<input
				type="text"
				required
				bind:value={renameValue}
				class="w-full rounded-xl border border-[#233047] bg-[#0b101b] px-3.5 py-2.5 text-sm text-white outline-none focus:border-accent-500"
			/>
			<div class="mt-4 flex justify-end gap-2">
				<button type="button" onclick={() => (renameNode = null)} class="rounded-xl border border-[#233047] px-4 py-2 text-xs font-medium text-slate-300 hover:bg-[#19253b]">Cancelar</button>
				<button type="submit" class="rounded-xl bg-accent-600 px-4 py-2 text-xs font-semibold text-white hover:bg-accent-500">Salvar</button>
			</div>
		</form>
	</div>
{/if}

{#if previewNode}
	{@const previewCat = getFileCategory(previewNode.type, previewNode.mime_type, previewNode.name)}
	{@const previewGalleryItems = nodes.filter((n) => {
		if (n.type !== 'file') return false;
		const c = getFileCategory(n.type, n.mime_type, n.name);
		if (previewCat === 'image') return c === 'image';
		if (previewCat === 'video') return c === 'video';
		if (previewCat === 'audio') return c === 'audio';
		return isPreviewable(n.mime_type, n.name);
	})}
	{#await import('$lib/components/explorer/PreviewModal.svelte') then { default: PreviewModal }}
		<PreviewModal
			node={previewNode}
			items={previewGalleryItems}
			onNavigate={(next) => (previewNode = next)}
			onClose={() => (previewNode = null)}
			onRequestCrop={(n) => {
				previewNode = null;
				cropNode = n;
			}}
		/>
	{/await}
{/if}

{#if cropNode}
	{#await import('$lib/components/explorer/ImageCropModal.svelte') then { default: ImageCropModal }}
		<ImageCropModal
			node={cropNode}
			onClose={() => (cropNode = null)}
			onSaved={loadNodes}
		/>
	{/await}
{/if}

{#if shareNode}
	{#await import('$lib/components/explorer/ShareModal.svelte') then { default: ShareModal }}
		<ShareModal
			node={shareNode}
			onClose={() => (shareNode = null)}
			onUpdated={loadNodes}
		/>
	{/await}
{/if}

{#if moveNodes}
	{#await import('$lib/components/explorer/MoveModal.svelte') then { default: MoveModal }}
		<MoveModal
			nodes={moveNodes}
			workspaceId={moveNodes[0]?.workspace_id || activeWsId || ''}
			onClose={() => (moveNodes = null)}
			onMoved={loadNodes}
		/>
	{/await}
{/if}

{#if albumNodes && albumNodes.length > 0}
	{#await import('$lib/components/explorer/AddToAlbumModal.svelte') then { default: AddToAlbumModal }}
		<AddToAlbumModal
			nodes={albumNodes}
			workspaceId={albumNodes[0]?.workspace_id || activeWsId || ''}
			onClose={() => (albumNodes = null)}
		/>
	{/await}
{/if}

{#if playlistNodes && playlistNodes.length > 0}
	{#await import('$lib/components/explorer/AddToPlaylistModal.svelte') then { default: AddToPlaylistModal }}
		<AddToPlaylistModal
			nodes={playlistNodes}
			workspaceId={playlistNodes[0]?.workspace_id || activeWsId || ''}
			onClose={() => (playlistNodes = null)}
		/>
	{/await}
{/if}

{#if uploadConflictState}
	<UploadConflictModal
		duplicateCount={uploadConflictState.duplicateCount}
		totalCount={uploadConflictState.totalCount}
		conflictNames={uploadConflictState.conflictNames}
		onResolve={(action) => uploadConflictState?.resolve(action)}
	/>
{/if}
