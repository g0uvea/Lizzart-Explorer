<script lang="ts">
	import { page } from '$app/stores';
	import { goto } from '$app/navigation';
	import type { MemoryAlbumSummary, StorageNode } from '$lib/types';
	import { workspaceStore } from '$lib/stores/workspace.svelte';
	import { toast } from '$lib/stores/toast.svelte';
	import { dialog } from '$lib/stores/dialog.svelte';
	import { formatBytes, formatDate, getFileCategory } from '$lib/utils';
	import LazyThumb from '$lib/components/explorer/LazyThumb.svelte';
	import {
		Images,
		Plus,
		Search,
		ArrowLeft,
		Pencil,
		Trash2,
		Image as ImageIcon,
		Film,
		Check,
		X,
		Sparkles,
		Layers,
		Loader2
	} from 'lucide-svelte';

	let activeWs = $derived(workspaceStore.active);
	let activeWsId = $derived(activeWs?.id ?? null);
	let selectedAlbumId = $derived($page.url.searchParams.get('album') || null);

	// Albums list state
	let albums = $state<MemoryAlbumSummary[]>([]);
	let currentPermission = $state<'owner' | 'editor' | 'viewer'>('viewer');
	let loadingList = $state(false);
	let searchQuery = $state('');

	// Album detail state
	let currentAlbum = $state<MemoryAlbumSummary | null>(null);
	let albumItems = $state<StorageNode[]>([]);
	let loadingDetail = $state(false);

	// Preview modal
	let previewNode = $state<StorageNode | null>(null);

	// Create / Edit album modal
	let showAlbumModal = $state(false);
	let editingAlbum = $state<MemoryAlbumSummary | null>(null);
	let formName = $state('');
	let formDescription = $state('');
	let savingAlbum = $state(false);

	// Add media picker modal
	let showAddMediaModal = $state(false);
	let pickerLoading = $state(false);
	let pickerMedia = $state<StorageNode[]>([]);
	let pickerFilter = $state<'all' | 'photos' | 'videos'>('all');
	let pickerSearch = $state('');
	let pickerSelectedIds = $state<Set<string>>(new Set());
	let addingMedia = $state(false);

	// Cover picker modal
	let showCoverModal = $state(false);
	let savingCover = $state(false);

	let canWrite = $derived(currentPermission === 'owner' || currentPermission === 'editor');

	let filteredAlbums = $derived.by(() => {
		const q = searchQuery.trim().toLowerCase();
		if (!q) return albums;
		return albums.filter(
			(a) =>
				a.name.toLowerCase().includes(q) ||
				(a.description || '').toLowerCase().includes(q)
		);
	});

	let albumItemIdSet = $derived(new Set(albumItems.map((i) => i.id)));

	let filteredPickerMedia = $derived.by(() => {
		const q = pickerSearch.trim().toLowerCase();
		return pickerMedia.filter((n) => {
			const cat = getFileCategory('file', n.mime_type, n.name);
			if (pickerFilter === 'photos' && cat !== 'image') return false;
			if (pickerFilter === 'videos' && cat !== 'video') return false;
			if (q && !n.name.toLowerCase().includes(q)) return false;
			return true;
		});
	});

	let coverCandidates = $derived.by(() => {
		const photos = albumItems.filter((n) => getFileCategory('file', n.mime_type, n.name) === 'image');
		return photos.length > 0 ? photos : albumItems;
	});

	async function loadAlbums() {
		if (!activeWsId) {
			albums = [];
			return;
		}
		loadingList = true;
		try {
			const res = await fetch(`/api/albums?workspaceId=${encodeURIComponent(activeWsId)}`);
			const payload = await res.json();
			if (!res.ok) {
				toast.error(payload.error || 'Erro ao carregar álbuns.');
				return;
			}
			albums = payload.albums || [];
			currentPermission = payload.currentPermission || 'viewer';
		} catch {
			toast.error('Erro de conexão ao carregar álbuns.');
		} finally {
			loadingList = false;
		}
	}

	async function loadAlbumDetail(albumId: string) {
		loadingDetail = true;
		try {
			const res = await fetch(`/api/albums/${encodeURIComponent(albumId)}`);
			const payload = await res.json();
			if (!res.ok) {
				toast.error(payload.error || 'Álbum não encontrado.');
				openAlbumsList();
				return;
			}
			currentAlbum = payload.album;
			albumItems = payload.items || [];
			currentPermission = payload.currentPermission || 'viewer';
		} catch {
			toast.error('Erro de conexão ao abrir álbum.');
		} finally {
			loadingDetail = false;
		}
	}

	$effect(() => {
		const wsId = activeWsId;
		const albumId = selectedAlbumId;
		if (!wsId) {
			albums = [];
			currentAlbum = null;
			albumItems = [];
			return;
		}
		if (albumId) {
			void loadAlbumDetail(albumId);
		} else {
			currentAlbum = null;
			albumItems = [];
			void loadAlbums();
		}
	});

	function openAlbum(albumId: string) {
		const params = new URLSearchParams();
		if (activeWsId) params.set('ws', activeWsId);
		params.set('album', albumId);
		goto(`/albums?${params.toString()}`);
	}

	function openAlbumsList() {
		const params = new URLSearchParams();
		if (activeWsId) params.set('ws', activeWsId);
		goto(params.toString() ? `/albums?${params.toString()}` : '/albums');
	}

	function openCreateModal() {
		editingAlbum = null;
		formName = '';
		formDescription = '';
		showAlbumModal = true;
	}

	function openEditModal(album: MemoryAlbumSummary) {
		editingAlbum = album;
		formName = album.name;
		formDescription = album.description || '';
		showAlbumModal = true;
	}

	async function submitAlbumModal(e: SubmitEvent) {
		e.preventDefault();
		if (!formName.trim() || !activeWsId) return;
		savingAlbum = true;
		try {
			if (editingAlbum) {
				const res = await fetch(`/api/albums/${editingAlbum.id}`, {
					method: 'PATCH',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({
						name: formName.trim(),
						description: formDescription.trim() || null
					})
				});
				const payload = await res.json();
				if (!res.ok) {
					toast.error(payload.error || 'Erro ao atualizar álbum.');
					return;
				}
				toast.success('Álbum atualizado!');
				showAlbumModal = false;
				if (selectedAlbumId) await loadAlbumDetail(selectedAlbumId);
				else await loadAlbums();
			} else {
				const res = await fetch('/api/albums', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({
						workspaceId: activeWsId,
						name: formName.trim(),
						description: formDescription.trim() || null
					})
				});
				const payload = await res.json();
				if (!res.ok) {
					toast.error(payload.error || 'Erro ao criar álbum.');
					return;
				}
				toast.success(`Álbum "${payload.album.name}" criado!`);
				showAlbumModal = false;
				openAlbum(payload.album.id);
			}
		} finally {
			savingAlbum = false;
		}
	}

	async function deleteAlbum(album: MemoryAlbumSummary) {
		const ok = await dialog.confirm({
			title: 'Excluir álbum',
			message: `Excluir o álbum "${album.name}"? As fotos e vídeos originais continuarão salvos normalmente na sua workspace.`,
			confirmText: 'Excluir álbum',
			variant: 'danger'
		});
		if (!ok) return;

		const res = await fetch(`/api/albums/${album.id}`, { method: 'DELETE' });
		if (!res.ok) {
			const payload = await res.json().catch(() => ({}));
			toast.error(payload.error || 'Erro ao excluir álbum.');
			return;
		}
		toast.info(`Álbum "${album.name}" excluído.`);
		if (selectedAlbumId === album.id) {
			openAlbumsList();
		} else {
			await loadAlbums();
		}
	}

	async function openAddMediaModal() {
		if (!activeWsId) return;
		showAddMediaModal = true;
		pickerFilter = 'all';
		pickerSearch = '';
		pickerSelectedIds = new Set();
		pickerLoading = true;

		try {
			const [photosRes, videosRes] = await Promise.all([
				fetch(`/api/files?view=photos&workspaceId=${encodeURIComponent(activeWsId)}&sort=date&dir=desc`),
				fetch(`/api/files?view=videos&workspaceId=${encodeURIComponent(activeWsId)}&sort=date&dir=desc`)
			]);
			const [photosData, videosData] = await Promise.all([photosRes.json(), videosRes.json()]);
			const combined: StorageNode[] = [
				...(photosRes.ok ? photosData.nodes || [] : []),
				...(videosRes.ok ? videosData.nodes || [] : [])
			];
			const seen = new Set<string>();
			const deduped = combined.filter((n) => {
				if (seen.has(n.id)) return false;
				seen.add(n.id);
				return true;
			});
			deduped.sort((a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime());
			pickerMedia = deduped;
		} catch {
			toast.error('Erro ao carregar fotos e vídeos da workspace.');
		} finally {
			pickerLoading = false;
		}
	}

	function togglePickerItem(id: string) {
		if (albumItemIdSet.has(id)) return;
		const next = new Set(pickerSelectedIds);
		if (next.has(id)) next.delete(id);
		else next.add(id);
		pickerSelectedIds = next;
	}

	async function confirmAddMedia() {
		if (!currentAlbum || pickerSelectedIds.size === 0) return;
		addingMedia = true;
		try {
			const res = await fetch(`/api/albums/${currentAlbum.id}/items`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ nodeIds: Array.from(pickerSelectedIds) })
			});
			const payload = await res.json();
			if (!res.ok) {
				toast.error(payload.error || 'Erro ao adicionar itens ao álbum.');
				return;
			}
			toast.success(
				payload.addedCount === 1
					? '1 item adicionado ao álbum!'
					: `${payload.addedCount} itens adicionados ao álbum!`
			);
			showAddMediaModal = false;
			await loadAlbumDetail(currentAlbum.id);
		} finally {
			addingMedia = false;
		}
	}

	async function setAlbumCover(node: StorageNode) {
		if (!currentAlbum || savingCover) return;
		savingCover = true;
		try {
			const res = await fetch(`/api/albums/${currentAlbum.id}`, {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ cover_node_id: node.id })
			});
			const payload = await res.json();
			if (!res.ok) {
				toast.error(payload.error || 'Não foi possível definir a capa.');
				return;
			}
			currentAlbum = {
				...currentAlbum,
				cover_node_id: node.id,
				cover_updated_at: node.updated_at
			};
			showCoverModal = false;
			toast.success('Capa do álbum atualizada!');
		} finally {
			savingCover = false;
		}
	}

	async function removeItemFromAlbum(node: StorageNode) {
		if (!currentAlbum) return;
		const res = await fetch(`/api/albums/${currentAlbum.id}/items`, {
			method: 'DELETE',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ nodeIds: [node.id] })
		});
		if (!res.ok) {
			const payload = await res.json().catch(() => ({}));
			toast.error(payload.error || 'Erro ao remover item do álbum.');
			return;
		}
		toast.info(`"${node.name}" removido do álbum.`);
		await loadAlbumDetail(currentAlbum.id);
	}

	function formatAlbumCounts(album: MemoryAlbumSummary): string {
		const parts: string[] = [];
		if (album.photo_count > 0) {
			parts.push(`${album.photo_count} ${album.photo_count === 1 ? 'foto' : 'fotos'}`);
		}
		if (album.video_count > 0) {
			parts.push(`${album.video_count} ${album.video_count === 1 ? 'vídeo' : 'vídeos'}`);
		}
		return parts.length > 0 ? parts.join(' • ') : 'Álbum vazio';
	}
</script>

<svelte:head>
	<title>
		{currentAlbum ? `${currentAlbum.name} — Álbuns de Recordações` : 'Álbuns de Recordações'} — Lizzart Explorer
	</title>
</svelte:head>

<div class="relative flex h-full min-h-0 min-w-0 flex-1 flex-col p-2.5 sm:p-3.5 lg:p-4">
	{#if !activeWs}
		<div class="flex flex-1 flex-col items-center justify-center px-4 py-12 text-center">
			<div class="w-full max-w-md rounded-2xl border border-[#1f2d45] bg-[#131c2e] p-6 shadow-2xl sm:p-8">
				<div class="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-accent-500/15 text-accent-400">
					<Layers class="h-7 w-7" />
				</div>
				<h1 class="text-lg font-bold text-white">Nenhuma Workspace Conectada</h1>
				<p class="mt-2 text-xs text-slate-400 sm:text-sm">
					Conecte-se a uma workspace para criar e visualizar seus Álbuns de Recordações.
				</p>
			</div>
		</div>
	{:else if selectedAlbumId && currentAlbum}
		<!-- ==================== ALBUM DETAIL VIEW ==================== -->
		<div class="mb-3 flex shrink-0 flex-col gap-3 border-b border-[#1a253a] pb-3 sm:flex-row sm:items-center sm:justify-between">
			<div class="flex min-w-0 items-start gap-2.5">
				<button
					type="button"
					onclick={openAlbumsList}
					class="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[#1f2d45] bg-[#131c2e] text-slate-300 transition hover:bg-[#19253c] hover:text-white"
					title="Voltar para Álbuns"
					aria-label="Voltar para Álbuns"
				>
					<ArrowLeft class="h-4 w-4" />
				</button>
				<div class="min-w-0 flex-1">
					<div class="flex flex-wrap items-center gap-2">
						<h1 class="truncate text-lg font-bold text-white sm:text-xl">{currentAlbum.name}</h1>
						<span class="rounded-lg bg-[#19253c] px-2 py-0.5 text-[11px] font-medium text-accent-300">
							{formatAlbumCounts(currentAlbum)}
						</span>
					</div>
					{#if currentAlbum.description}
						<p class="mt-0.5 line-clamp-2 text-xs text-slate-400">{currentAlbum.description}</p>
					{/if}
				</div>
			</div>

			{#if canWrite}
				<div class="flex flex-wrap items-center gap-2">
					<button
						type="button"
						onclick={openAddMediaModal}
						class="inline-flex items-center gap-1.5 rounded-xl bg-accent-600 px-3.5 py-2 text-xs font-semibold text-white shadow-lg shadow-accent-600/25 transition hover:bg-accent-500 sm:text-sm"
					>
						<Plus class="h-4 w-4" />
						Adicionar fotos/vídeos
					</button>
					{#if albumItems.length > 0}
						<button
							type="button"
							onclick={() => (showCoverModal = true)}
							class="inline-flex items-center gap-1.5 rounded-xl border border-[#233047] bg-[#131c2e] px-3 py-2 text-xs font-medium text-slate-200 transition hover:bg-[#1b273e]"
						>
							<ImageIcon class="h-3.5 w-3.5 text-accent-400" />
							Escolher capa
						</button>
					{/if}
					<button
						type="button"
						onclick={() => currentAlbum && openEditModal(currentAlbum)}
						class="rounded-xl border border-[#233047] bg-[#131c2e] p-2 text-slate-300 transition hover:bg-[#1b273e] hover:text-white"
						title="Editar álbum"
						aria-label="Editar álbum"
					>
						<Pencil class="h-4 w-4" />
					</button>
					<button
						type="button"
						onclick={() => currentAlbum && deleteAlbum(currentAlbum)}
						class="rounded-xl border border-rose-500/30 bg-rose-500/10 p-2 text-rose-300 transition hover:bg-rose-500/20"
						title="Excluir álbum"
						aria-label="Excluir álbum"
					>
						<Trash2 class="h-4 w-4" />
					</button>
				</div>
			{/if}
		</div>

		<div class="min-h-0 flex-1 overflow-y-auto pr-1">
			{#if loadingDetail}
				<div class="flex items-center justify-center py-20 text-xs text-slate-400">
					<Loader2 class="mr-2 h-4 w-4 animate-spin text-accent-400" />
					Carregando recordações...
				</div>
			{:else if albumItems.length === 0}
				<div class="flex flex-col items-center justify-center rounded-2xl border border-dashed border-[#233047] bg-[#0e1525]/50 px-4 py-16 text-center">
					<div class="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-[#131c2e] text-accent-400">
						<Images class="h-7 w-7" />
					</div>
					<h3 class="text-base font-semibold text-white">Este álbum ainda está vazio</h3>
					<p class="mt-1 max-w-sm text-xs text-slate-400">
						Adicione fotos e vídeos da sua workspace e escolha qualquer foto como capa do álbum.
					</p>
					{#if canWrite}
						<button
							type="button"
							onclick={openAddMediaModal}
							class="mt-5 inline-flex items-center gap-2 rounded-xl bg-accent-600 px-4 py-2 text-xs font-semibold text-white hover:bg-accent-500"
						>
							<Plus class="h-4 w-4" />
							Adicionar fotos e vídeos
						</button>
					{/if}
				</div>
			{:else}
				<div class="grid grid-cols-2 gap-1.5 pb-6 sm:grid-cols-3 sm:gap-2 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
					{#each albumItems as node (node.id)}
						{@const cat = getFileCategory('file', node.mime_type, node.name)}
						{@const isCover = currentAlbum.cover_node_id === node.id}
						<!-- svelte-ignore a11y_click_events_have_key_events -->
						<div
							onclick={() => (previewNode = node)}
							role="button"
							tabindex="0"
							class="group relative aspect-square w-full cursor-pointer overflow-hidden rounded-lg bg-[#0e1525] ring-1 transition-colors {isCover
								? 'ring-2 ring-accent-400'
								: 'ring-[#1f2d45]/80 hover:ring-accent-500/50'}"
						>
							<LazyThumb
								src="/api/files/{node.id}/thumb?v={encodeURIComponent(node.updated_at)}"
								alt={node.name}
								type="file"
								mime={node.mime_type}
								name={node.name}
								isVideo={cat === 'video'}
							/>

							{#if isCover}
								<span class="pointer-events-none absolute top-2 left-2 inline-flex items-center gap-1 rounded-md bg-accent-600/90 px-1.5 py-0.5 text-[10px] font-semibold text-white shadow">
									<Sparkles class="h-2.5 w-2.5" /> Capa
								</span>
							{/if}

							{#if canWrite}
								<div class="absolute top-1.5 right-1.5 flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
									{#if !isCover}
										<button
											type="button"
											onclick={(e) => {
												e.stopPropagation();
												setAlbumCover(node);
											}}
											class="rounded-lg bg-black/70 p-1.5 text-slate-200 transition hover:bg-accent-600 hover:text-white"
											title="Definir como capa do álbum"
											aria-label="Definir como capa do álbum"
										>
											<ImageIcon class="h-3.5 w-3.5" />
										</button>
									{/if}
									<button
										type="button"
										onclick={(e) => {
											e.stopPropagation();
											removeItemFromAlbum(node);
										}}
										class="rounded-lg bg-black/70 p-1.5 text-slate-200 transition hover:bg-rose-600 hover:text-white"
										title="Remover do álbum"
										aria-label="Remover do álbum"
									>
										<X class="h-3.5 w-3.5" />
									</button>
								</div>
							{/if}

							<div class="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 via-black/35 to-transparent px-2 pt-5 pb-1.5 opacity-0 transition-opacity group-hover:opacity-100">
								<p class="truncate text-[11px] font-medium text-white">{node.name}</p>
								<p class="truncate text-[10px] text-slate-300/80">
									{formatBytes(node.size_bytes)} • {formatDate(node.updated_at)}
								</p>
							</div>
						</div>
					{/each}
				</div>
			{/if}
		</div>
	{:else}
		<!-- ==================== ALBUMS LIST VIEW ==================== -->
		<div class="mb-3 flex shrink-0 flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
			<div class="relative w-full sm:max-w-md">
				<Search class="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-slate-500" />
				<input
					type="text"
					bind:value={searchQuery}
					placeholder="Buscar álbuns de recordações..."
					class="w-full rounded-xl border border-[#1f2d45] bg-[#131c2e] py-2.5 pr-9 pl-10 text-sm text-white placeholder-slate-500 outline-none transition focus:border-accent-500 focus:ring-2 focus:ring-accent-500/20"
				/>
				{#if searchQuery}
					<button
						type="button"
						onclick={() => (searchQuery = '')}
						class="absolute top-1/2 right-2.5 -translate-y-1/2 rounded p-1 text-slate-400 hover:text-white"
						aria-label="Limpar busca"
					>
						<X class="h-3.5 w-3.5" />
					</button>
				{/if}
			</div>

			{#if canWrite}
				<button
					type="button"
					onclick={openCreateModal}
					class="inline-flex items-center justify-center gap-2 rounded-xl bg-accent-600 px-4 py-2.5 text-xs font-semibold text-white shadow-lg shadow-accent-600/25 transition hover:bg-accent-500 sm:text-sm"
				>
					<Plus class="h-4 w-4" />
					Novo Álbum
				</button>
			{/if}
		</div>

		<div class="mb-3 flex shrink-0 items-center justify-between border-b border-[#1a253a] pb-2.5">
			<div>
				<h1 class="text-sm font-semibold text-white sm:text-base">Álbuns de Recordações</h1>
				<p class="text-[11px] text-slate-400">
					Reúna suas fotos e vídeos favoritos em coleções com capa personalizada.
				</p>
			</div>
			<span class="rounded-lg bg-[#131c2e] px-2.5 py-1 text-xs font-medium text-slate-300">
				{albums.length} {albums.length === 1 ? 'álbum' : 'álbuns'}
			</span>
		</div>

		<div class="min-h-0 flex-1 overflow-y-auto pr-1">
			{#if loadingList}
				<div class="flex items-center justify-center py-20 text-xs text-slate-400">
					<Loader2 class="mr-2 h-4 w-4 animate-spin text-accent-400" />
					Carregando álbuns...
				</div>
			{:else if filteredAlbums.length === 0}
				<div class="flex flex-col items-center justify-center rounded-2xl border border-dashed border-[#233047] bg-[#0e1525]/50 px-4 py-16 text-center">
					<div class="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-[#131c2e] text-accent-400">
						<Images class="h-7 w-7" />
					</div>
					<h3 class="text-base font-semibold text-white">
						{searchQuery ? `Nenhum álbum encontrado para "${searchQuery}"` : 'Nenhum álbum criado ainda'}
					</h3>
					<p class="mt-1 max-w-sm text-xs text-slate-400">
						Crie seu primeiro Álbum de Recordações para organizar fotos e vídeos especiais juntos.
					</p>
					{#if canWrite && !searchQuery}
						<button
							type="button"
							onclick={openCreateModal}
							class="mt-5 inline-flex items-center gap-2 rounded-xl bg-accent-600 px-4 py-2 text-xs font-semibold text-white hover:bg-accent-500"
						>
							<Plus class="h-4 w-4" />
							Criar primeiro álbum
						</button>
					{/if}
				</div>
			{:else}
				<div class="grid grid-cols-2 gap-3 pb-6 sm:grid-cols-3 sm:gap-4 lg:grid-cols-4 xl:grid-cols-5">
					{#each filteredAlbums as album (album.id)}
						<!-- svelte-ignore a11y_click_events_have_key_events -->
						<div
							onclick={() => openAlbum(album.id)}
							role="button"
							tabindex="0"
							class="group flex cursor-pointer flex-col overflow-hidden rounded-2xl border border-[#1f2d45] bg-[#131c2e] transition-colors hover:border-accent-500/45 hover:bg-[#172238]"
						>
							<!-- Album Cover Thumbnail -->
							<div class="relative aspect-square w-full overflow-hidden bg-[#0e1525]">
								{#if album.cover_node_id}
									<LazyThumb
										src="/api/files/{album.cover_node_id}/thumb?v={encodeURIComponent(album.cover_updated_at || album.updated_at)}"
										alt={album.name}
										type="file"
										mime="image/jpeg"
										name={album.name}
									/>
								{:else}
									<div class="flex h-full w-full flex-col items-center justify-center gap-2 text-slate-600">
										<Images class="h-10 w-10" />
										<span class="text-[11px] font-medium">Sem capa</span>
									</div>
								{/if}

								{#if canWrite}
									<div class="absolute top-2 right-2 flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100">
										<button
											type="button"
											onclick={(e) => {
												e.stopPropagation();
												openEditModal(album);
											}}
											class="rounded-lg bg-black/70 p-1.5 text-slate-200 hover:bg-black/90 hover:text-white"
											title="Editar álbum"
											aria-label="Editar álbum"
										>
											<Pencil class="h-3.5 w-3.5" />
										</button>
										<button
											type="button"
											onclick={(e) => {
												e.stopPropagation();
												deleteAlbum(album);
											}}
											class="rounded-lg bg-black/70 p-1.5 text-rose-300 hover:bg-rose-600 hover:text-white"
											title="Excluir álbum"
											aria-label="Excluir álbum"
										>
											<Trash2 class="h-3.5 w-3.5" />
										</button>
									</div>
								{/if}

								<div class="pointer-events-none absolute right-2 bottom-2 flex items-center gap-1">
									{#if album.photo_count > 0}
										<span class="inline-flex items-center gap-1 rounded-md bg-black/75 px-1.5 py-0.5 text-[10px] font-medium text-slate-200">
											<ImageIcon class="h-2.5 w-2.5 text-accent-400" /> {album.photo_count}
										</span>
									{/if}
									{#if album.video_count > 0}
										<span class="inline-flex items-center gap-1 rounded-md bg-black/75 px-1.5 py-0.5 text-[10px] font-medium text-slate-200">
											<Film class="h-2.5 w-2.5 text-violet-400" /> {album.video_count}
										</span>
									{/if}
								</div>
							</div>

							<div class="flex flex-1 flex-col justify-between p-3">
								<div>
									<p class="truncate text-sm font-semibold text-white" title={album.name}>
										{album.name}
									</p>
									<p class="mt-0.5 truncate text-[11px] text-slate-400">
										{formatAlbumCounts(album)}
									</p>
								</div>
								{#if album.description}
									<p class="mt-1.5 line-clamp-1 text-[11px] text-slate-500">
										{album.description}
									</p>
								{/if}
							</div>
						</div>
					{/each}
				</div>
			{/if}
		</div>
	{/if}
</div>

<!-- Create / Edit Album Modal -->
{#if showAlbumModal}
	<div class="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
		<form
			onsubmit={submitAlbumModal}
			class="w-full max-w-md rounded-2xl border border-[#233047] bg-[#131c2e] p-5 shadow-2xl"
		>
			<div class="mb-4 flex items-center justify-between">
				<h3 class="text-base font-semibold text-white">
					{editingAlbum ? 'Editar Álbum' : 'Novo Álbum de Recordações'}
				</h3>
				<button
					type="button"
					onclick={() => (showAlbumModal = false)}
					class="rounded-lg p-1 text-slate-400 hover:bg-[#1b273d] hover:text-white"
				>
					<X class="h-4 w-4" />
				</button>
			</div>

			<div class="space-y-3">
				<div>
					<label class="mb-1 block text-xs font-medium text-slate-300" for="album-name">
						Nome do álbum
					</label>
					<input
						id="album-name"
						type="text"
						required
						maxlength="160"
						bind:value={formName}
						placeholder="Ex.: Viagem à praia, Aniversário 2026..."
						class="w-full rounded-xl border border-[#233047] bg-[#0b101b] px-3.5 py-2.5 text-sm text-white outline-none focus:border-accent-500"
					/>
				</div>
				<div>
					<label class="mb-1 block text-xs font-medium text-slate-300" for="album-desc">
						Descrição (opcional)
					</label>
					<textarea
						id="album-desc"
						rows="3"
						maxlength="500"
						bind:value={formDescription}
						placeholder="Uma breve recordação sobre este álbum..."
						class="w-full resize-none rounded-xl border border-[#233047] bg-[#0b101b] px-3.5 py-2.5 text-sm text-white outline-none focus:border-accent-500"
					></textarea>
				</div>
			</div>

			<div class="mt-5 flex justify-end gap-2">
				<button
					type="button"
					onclick={() => (showAlbumModal = false)}
					class="rounded-xl border border-[#233047] px-4 py-2 text-xs font-medium text-slate-300 hover:bg-[#19253b]"
				>
					Cancelar
				</button>
				<button
					type="submit"
					disabled={savingAlbum}
					class="rounded-xl bg-accent-600 px-4 py-2 text-xs font-semibold text-white hover:bg-accent-500 disabled:opacity-50"
				>
					{savingAlbum ? 'Salvando...' : editingAlbum ? 'Salvar alterações' : 'Criar álbum'}
				</button>
			</div>
		</form>
	</div>
{/if}

<!-- Add Photos & Videos Picker Modal -->
{#if showAddMediaModal && currentAlbum}
	<div class="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-3 sm:p-5">
		<div class="flex max-h-[88dvh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-[#233047] bg-[#111929] shadow-2xl">
			<div class="flex items-center justify-between gap-2 border-b border-[#1f2d45] px-4 py-3.5 sm:px-5">
				<div>
					<h3 class="text-sm font-semibold text-white sm:text-base">
						Adicionar fotos e vídeos em "{currentAlbum.name}"
					</h3>
					<p class="text-[11px] text-slate-400">
						Selecione quantas fotos e vídeos quiser da sua workspace.
					</p>
				</div>
				<button
					type="button"
					onclick={() => (showAddMediaModal = false)}
					class="rounded-lg p-1.5 text-slate-400 hover:bg-[#1b273d] hover:text-white"
				>
					<X class="h-4 w-4" />
				</button>
			</div>

			<div class="flex flex-wrap items-center justify-between gap-2 border-b border-[#1f2d45] bg-[#0e1525] px-4 py-2.5 sm:px-5">
				<div class="flex items-center gap-1 rounded-xl border border-[#233047] bg-[#0b101b] p-1 text-xs">
					<button
						type="button"
						onclick={() => (pickerFilter = 'all')}
						class="rounded-lg px-2.5 py-1 font-medium transition {pickerFilter === 'all'
							? 'bg-accent-600 text-white'
							: 'text-slate-400 hover:text-white'}"
					>
						Todos
					</button>
					<button
						type="button"
						onclick={() => (pickerFilter = 'photos')}
						class="rounded-lg px-2.5 py-1 font-medium transition {pickerFilter === 'photos'
							? 'bg-accent-600 text-white'
							: 'text-slate-400 hover:text-white'}"
					>
						Fotos
					</button>
					<button
						type="button"
						onclick={() => (pickerFilter = 'videos')}
						class="rounded-lg px-2.5 py-1 font-medium transition {pickerFilter === 'videos'
							? 'bg-accent-600 text-white'
							: 'text-slate-400 hover:text-white'}"
					>
						Vídeos
					</button>
				</div>

				<div class="relative flex-1 sm:max-w-xs">
					<Search class="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
					<input
						type="text"
						bind:value={pickerSearch}
						placeholder="Filtrar por nome..."
						class="w-full rounded-xl border border-[#233047] bg-[#0b101b] py-1.5 pr-3 pl-8 text-xs text-white placeholder-slate-500 outline-none focus:border-accent-500"
					/>
				</div>
			</div>

			<div class="min-h-0 flex-1 overflow-y-auto p-3 sm:p-4">
				{#if pickerLoading}
					<div class="flex items-center justify-center py-16 text-xs text-slate-400">
						<Loader2 class="mr-2 h-4 w-4 animate-spin text-accent-400" />
						Carregando fotos e vídeos...
					</div>
				{:else if filteredPickerMedia.length === 0}
					<div class="py-16 text-center text-xs text-slate-400">
						Nenhuma foto ou vídeo encontrado nesta workspace.
					</div>
				{:else}
					<div class="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6">
						{#each filteredPickerMedia as item (item.id)}
							{@const alreadyIn = albumItemIdSet.has(item.id)}
							{@const selected = pickerSelectedIds.has(item.id)}
							{@const cat = getFileCategory('file', item.mime_type, item.name)}
							<button
								type="button"
								disabled={alreadyIn}
								onclick={() => togglePickerItem(item.id)}
								class="group relative aspect-square overflow-hidden rounded-lg bg-[#0e1525] text-left transition {alreadyIn
									? 'cursor-default opacity-50 ring-1 ring-[#1f2d45]'
									: selected
										? 'ring-2 ring-accent-400'
										: 'ring-1 ring-[#1f2d45] hover:ring-accent-500/60'}"
							>
								<LazyThumb
									src="/api/files/{item.id}/thumb?v={encodeURIComponent(item.updated_at)}"
									alt={item.name}
									type="file"
									mime={item.mime_type}
									name={item.name}
									isVideo={cat === 'video'}
								/>
								{#if alreadyIn}
									<span class="absolute top-1.5 left-1.5 rounded bg-black/80 px-1.5 py-0.5 text-[10px] font-semibold text-slate-300">
										No álbum
									</span>
								{:else if selected}
									<div class="absolute top-1.5 left-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-accent-500 text-white shadow">
										<Check class="h-3.5 w-3.5" />
									</div>
								{/if}
							</button>
						{/each}
					</div>
				{/if}
			</div>

			<div class="flex items-center justify-between gap-3 border-t border-[#1f2d45] bg-[#0e1525] px-4 py-3 sm:px-5">
				<span class="text-xs text-slate-400">
					{pickerSelectedIds.size} {pickerSelectedIds.size === 1 ? 'item selecionado' : 'itens selecionados'}
				</span>
				<div class="flex items-center gap-2">
					<button
						type="button"
						onclick={() => (showAddMediaModal = false)}
						class="rounded-xl border border-[#233047] px-3.5 py-2 text-xs font-medium text-slate-300 hover:bg-[#19253b]"
					>
						Cancelar
					</button>
					<button
						type="button"
						disabled={pickerSelectedIds.size === 0 || addingMedia}
						onclick={confirmAddMedia}
						class="rounded-xl bg-accent-600 px-4 py-2 text-xs font-semibold text-white hover:bg-accent-500 disabled:opacity-50"
					>
						{addingMedia ? 'Adicionando...' : `Adicionar (${pickerSelectedIds.size})`}
					</button>
				</div>
			</div>
		</div>
	</div>
{/if}

<!-- Choose Album Cover Modal -->
{#if showCoverModal && currentAlbum}
	<div class="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-3 sm:p-5">
		<div class="flex max-h-[85dvh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-[#233047] bg-[#111929] shadow-2xl">
			<div class="flex items-center justify-between gap-2 border-b border-[#1f2d45] px-4 py-3.5 sm:px-5">
				<div>
					<h3 class="text-sm font-semibold text-white sm:text-base">Escolher capa do álbum</h3>
					<p class="text-[11px] text-slate-400">
						Clique na foto que deseja usar como capa de "{currentAlbum.name}".
					</p>
				</div>
				<button
					type="button"
					onclick={() => (showCoverModal = false)}
					class="rounded-lg p-1.5 text-slate-400 hover:bg-[#1b273d] hover:text-white"
				>
					<X class="h-4 w-4" />
				</button>
			</div>

			<div class="min-h-0 flex-1 overflow-y-auto p-3 sm:p-4">
				<div class="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-5">
					{#each coverCandidates as item (item.id)}
						{@const isCurrent = currentAlbum.cover_node_id === item.id}
						{@const cat = getFileCategory('file', item.mime_type, item.name)}
						<button
							type="button"
							disabled={savingCover}
							onclick={() => setAlbumCover(item)}
							class="relative aspect-square overflow-hidden rounded-lg bg-[#0e1525] transition {isCurrent
								? 'ring-2 ring-accent-400'
								: 'ring-1 ring-[#1f2d45] hover:ring-accent-400'}"
						>
							<LazyThumb
								src="/api/files/{item.id}/thumb?v={encodeURIComponent(item.updated_at)}"
								alt={item.name}
								type="file"
								mime={item.mime_type}
								name={item.name}
								isVideo={cat === 'video'}
							/>
							{#if isCurrent}
								<span class="absolute top-1.5 left-1.5 inline-flex items-center gap-1 rounded bg-accent-600/95 px-1.5 py-0.5 text-[10px] font-semibold text-white shadow">
									<Check class="h-2.5 w-2.5" /> Atual
								</span>
							{/if}
						</button>
					{/each}
				</div>
			</div>
		</div>
	</div>
{/if}

<!-- Full Media Preview Modal with Gallery Navigation inside the Album -->
{#if previewNode}
	{#await import('$lib/components/explorer/PreviewModal.svelte') then { default: PreviewModal }}
		<PreviewModal
			node={previewNode}
			items={albumItems}
			onNavigate={(next) => (previewNode = next)}
			onClose={() => (previewNode = null)}
		/>
	{/await}
{/if}
