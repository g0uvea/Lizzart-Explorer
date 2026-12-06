<script lang="ts">
	import type { AudioPlaylistSummary, StorageNode } from '$lib/types';
	import { toast } from '$lib/stores/toast.svelte';
	import { dialog } from '$lib/stores/dialog.svelte';
	import { formatBytes, formatDate } from '$lib/utils';
	import {
		ListMusic,
		Music,
		Plus,
		Play,
		Pause,
		SkipBack,
		SkipForward,
		Repeat,
		Shuffle,
		Volume2,
		VolumeX,
		Pencil,
		Trash2,
		ArrowLeft,
		X,
		Check,
		Search,
		Loader2
	} from 'lucide-svelte';

	interface Props {
		workspaceId: string;
		allAudios: StorageNode[];
		canWrite: boolean;
		onOpenContextMenu: (e: MouseEvent, node: StorageNode) => void;
		onAddNodeToPlaylist: (node: StorageNode) => void;
	}

	let { workspaceId, allAudios, canWrite, onOpenContextMenu, onAddNodeToPlaylist }: Props =
		$props();

	let playlists = $state<AudioPlaylistSummary[]>([]);
	let loadingPlaylists = $state(false);

	let activePlaylist = $state<AudioPlaylistSummary | null>(null);
	let playlistTracks = $state<StorageNode[]>([]);
	let loadingTracks = $state(false);

	// Create / Edit playlist modal
	let showPlaylistModal = $state(false);
	let editingPlaylist = $state<AudioPlaylistSummary | null>(null);
	let formName = $state('');
	let formDescription = $state('');
	let savingPlaylist = $state(false);

	// Add tracks picker modal
	let showAddTracksModal = $state(false);
	let pickerSearch = $state('');
	let pickerSelected = $state<Set<string>>(new Set());
	let addingTracks = $state(false);

	// Continuous audio player state
	let audioEl = $state<HTMLAudioElement | null>(null);
	let queue = $state<StorageNode[]>([]);
	let queueIndex = $state(-1);
	let isPlaying = $state(false);
	let currentTime = $state(0);
	let duration = $state(0);
	let volume = $state(1);
	let muted = $state(false);
	let isLooping = $state(false);
	let isShuffled = $state(false);

	let currentTrack = $derived(
		queueIndex >= 0 && queueIndex < queue.length ? queue[queueIndex] : null
	);
	let currentTrackUrl = $derived(
		currentTrack
			? `/api/files/${currentTrack.id}/content?v=${encodeURIComponent(currentTrack.updated_at)}`
			: ''
	);

	let playlistTrackIds = $derived(new Set(playlistTracks.map((t) => t.id)));
	let filteredPickerAudios = $derived.by(() => {
		const q = pickerSearch.trim().toLowerCase();
		if (!q) return allAudios;
		return allAudios.filter((a) => a.name.toLowerCase().includes(q));
	});

	async function loadPlaylists() {
		if (!workspaceId) return;
		loadingPlaylists = true;
		try {
			const res = await fetch(`/api/playlists?workspaceId=${encodeURIComponent(workspaceId)}`);
			const payload = await res.json();
			if (res.ok) playlists = payload.playlists || [];
		} catch {
			toast.error('Erro ao carregar playlists.');
		} finally {
			loadingPlaylists = false;
		}
	}

	async function openPlaylist(playlist: AudioPlaylistSummary) {
		loadingTracks = true;
		activePlaylist = playlist;
		try {
			const res = await fetch(`/api/playlists/${playlist.id}`);
			const payload = await res.json();
			if (!res.ok) {
				toast.error(payload.error || 'Playlist não encontrada.');
				activePlaylist = null;
				return;
			}
			activePlaylist = payload.playlist;
			playlistTracks = payload.tracks || [];
		} catch {
			toast.error('Erro ao carregar faixas da playlist.');
		} finally {
			loadingTracks = false;
		}
	}

	$effect(() => {
		void workspaceId;
		activePlaylist = null;
		playlistTracks = [];
		void loadPlaylists();
	});

	function openCreateModal() {
		editingPlaylist = null;
		formName = '';
		formDescription = '';
		showPlaylistModal = true;
	}

	function openEditModal(p: AudioPlaylistSummary) {
		editingPlaylist = p;
		formName = p.name;
		formDescription = p.description || '';
		showPlaylistModal = true;
	}

	async function submitPlaylist(e: SubmitEvent) {
		e.preventDefault();
		if (!formName.trim()) return;
		savingPlaylist = true;
		try {
			if (editingPlaylist) {
				const res = await fetch(`/api/playlists/${editingPlaylist.id}`, {
					method: 'PATCH',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({
						name: formName.trim(),
						description: formDescription.trim() || null
					})
				});
				const payload = await res.json();
				if (!res.ok) {
					toast.error(payload.error || 'Erro ao atualizar playlist.');
					return;
				}
				toast.success('Playlist atualizada!');
				showPlaylistModal = false;
				await loadPlaylists();
				if (activePlaylist?.id === editingPlaylist.id) {
					await openPlaylist(editingPlaylist);
				}
			} else {
				const res = await fetch('/api/playlists', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({
						workspaceId,
						name: formName.trim(),
						description: formDescription.trim() || null
					})
				});
				const payload = await res.json();
				if (!res.ok) {
					toast.error(payload.error || 'Erro ao criar playlist.');
					return;
				}
				toast.success(`Playlist "${payload.playlist.name}" criada!`);
				showPlaylistModal = false;
				await loadPlaylists();
				await openPlaylist(payload.playlist);
			}
		} finally {
			savingPlaylist = false;
		}
	}

	async function deletePlaylist(p: AudioPlaylistSummary) {
		const ok = await dialog.confirm({
			title: 'Excluir playlist',
			message: `Excluir a playlist "${p.name}"? Os arquivos de áudio originais não serão apagados.`,
			confirmText: 'Excluir playlist',
			variant: 'danger'
		});
		if (!ok) return;

		const res = await fetch(`/api/playlists/${p.id}`, { method: 'DELETE' });
		if (!res.ok) {
			const payload = await res.json().catch(() => ({}));
			toast.error(payload.error || 'Erro ao excluir playlist.');
			return;
		}
		toast.info(`Playlist "${p.name}" excluída.`);
		if (activePlaylist?.id === p.id) {
			activePlaylist = null;
			playlistTracks = [];
		}
		await loadPlaylists();
	}

	function openAddTracksModal() {
		pickerSearch = '';
		pickerSelected = new Set();
		showAddTracksModal = true;
	}

	function togglePickerTrack(id: string) {
		if (playlistTrackIds.has(id)) return;
		const next = new Set(pickerSelected);
		if (next.has(id)) next.delete(id);
		else next.add(id);
		pickerSelected = next;
	}

	async function confirmAddTracks() {
		if (!activePlaylist || pickerSelected.size === 0) return;
		addingTracks = true;
		try {
			const res = await fetch(`/api/playlists/${activePlaylist.id}/items`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ nodeIds: Array.from(pickerSelected) })
			});
			const payload = await res.json();
			if (!res.ok) {
				toast.error(payload.error || 'Erro ao adicionar áudios.');
				return;
			}
			toast.success(
				payload.addedCount === 1
					? '1 áudio adicionado à playlist!'
					: `${payload.addedCount} áudios adicionados à playlist!`
			);
			showAddTracksModal = false;
			await openPlaylist(activePlaylist);
			await loadPlaylists();
		} finally {
			addingTracks = false;
		}
	}

	async function removeTrackFromPlaylist(track: StorageNode) {
		if (!activePlaylist) return;
		const res = await fetch(`/api/playlists/${activePlaylist.id}/items`, {
			method: 'DELETE',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ nodeIds: [track.id] })
		});
		if (!res.ok) {
			toast.error('Erro ao remover áudio da playlist.');
			return;
		}
		toast.info(`"${track.name}" removido da playlist.`);
		await openPlaylist(activePlaylist);
		await loadPlaylists();
	}

	// Player controls
	function playQueue(tracks: StorageNode[], startIdx = 0) {
		if (tracks.length === 0) {
			toast.info('Esta playlist ainda não possui áudios.');
			return;
		}
		queue = [...tracks];
		queueIndex = Math.max(0, Math.min(tracks.length - 1, startIdx));
		currentTime = 0;
		duration = 0;
		queueMicrotask(() => {
			audioEl?.play().catch(() => {});
		});
	}

	async function playPlaylistById(p: AudioPlaylistSummary) {
		const res = await fetch(`/api/playlists/${p.id}`);
		const payload = await res.json();
		if (res.ok && Array.isArray(payload.tracks)) {
			playQueue(payload.tracks, 0);
		}
	}

	function togglePlay() {
		if (!audioEl) return;
		if (audioEl.paused) audioEl.play().catch(() => {});
		else audioEl.pause();
	}

	function playPrev() {
		if (queue.length === 0) return;
		if (currentTime > 3 && audioEl) {
			audioEl.currentTime = 0;
			return;
		}
		const prevIdx = queueIndex > 0 ? queueIndex - 1 : queue.length - 1;
		playQueue(queue, prevIdx);
	}

	function playNext() {
		if (queue.length === 0) return;
		if (isShuffled && queue.length > 1) {
			let nextIdx = queueIndex;
			while (nextIdx === queueIndex) {
				nextIdx = Math.floor(Math.random() * queue.length);
			}
			playQueue(queue, nextIdx);
			return;
		}
		if (queueIndex < queue.length - 1) {
			playQueue(queue, queueIndex + 1);
		} else if (isLooping) {
			playQueue(queue, 0);
		} else {
			isPlaying = false;
		}
	}

	function formatTime(sec: number): string {
		if (!Number.isFinite(sec) || sec < 0) return '00:00';
		const m = Math.floor(sec / 60);
		const s = Math.floor(sec % 60);
		return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
	}
</script>

<div class="flex flex-1 flex-col gap-5 pb-24">
	{#if activePlaylist}
		<!-- ==================== PLAYLIST DETAIL VIEW ==================== -->
		<div class="flex flex-col gap-3 rounded-2xl border border-[#1f2d45] bg-[#131c2e] p-4 sm:flex-row sm:items-center sm:justify-between">
			<div class="flex min-w-0 items-center gap-3">
				<button
					type="button"
					onclick={() => {
						activePlaylist = null;
						playlistTracks = [];
					}}
					class="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[#233047] bg-[#0e1525] text-slate-300 hover:bg-[#19253c] hover:text-white"
					title="Voltar para Áudios"
				>
					<ArrowLeft class="h-4 w-4" />
				</button>
				<div class="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-accent-500/15 text-accent-400">
					<ListMusic class="h-6 w-6" />
				</div>
				<div class="min-w-0">
					<h2 class="truncate text-base font-bold text-white sm:text-lg">{activePlaylist.name}</h2>
					<p class="truncate text-xs text-slate-400">
						{playlistTracks.length} {playlistTracks.length === 1 ? 'faixa' : 'faixas'}
						{#if activePlaylist.description} • {activePlaylist.description}{/if}
					</p>
				</div>
			</div>

			<div class="flex flex-wrap items-center gap-2">
				{#if playlistTracks.length > 0}
					<button
						type="button"
						onclick={() => playQueue(playlistTracks, 0)}
						class="inline-flex items-center gap-1.5 rounded-xl bg-accent-600 px-3.5 py-2 text-xs font-semibold text-white shadow hover:bg-accent-500"
					>
						<Play class="h-3.5 w-3.5 fill-white" />
						Reproduzir tudo
					</button>
				{/if}
				{#if canWrite}
					<button
						type="button"
						onclick={openAddTracksModal}
						class="inline-flex items-center gap-1.5 rounded-xl border border-[#233047] bg-[#0e1525] px-3 py-2 text-xs font-medium text-slate-200 hover:bg-[#19253c]"
					>
						<Plus class="h-3.5 w-3.5 text-accent-400" />
						Adicionar áudios
					</button>
					<button
						type="button"
						onclick={() => activePlaylist && openEditModal(activePlaylist)}
						class="rounded-xl border border-[#233047] bg-[#0e1525] p-2 text-slate-300 hover:bg-[#19253c] hover:text-white"
						title="Editar playlist"
					>
						<Pencil class="h-4 w-4" />
					</button>
					<button
						type="button"
						onclick={() => activePlaylist && deletePlaylist(activePlaylist)}
						class="rounded-xl border border-rose-500/30 bg-rose-500/10 p-2 text-rose-300 hover:bg-rose-500/20"
						title="Excluir playlist"
					>
						<Trash2 class="h-4 w-4" />
					</button>
				{/if}
			</div>
		</div>

		{#if loadingTracks}
			<div class="flex items-center justify-center py-12 text-xs text-slate-400">
				<Loader2 class="mr-2 h-4 w-4 animate-spin text-accent-400" />
				Carregando faixas...
			</div>
		{:else if playlistTracks.length === 0}
			<div class="flex flex-col items-center justify-center rounded-2xl border border-dashed border-[#233047] bg-[#0e1525]/50 px-4 py-12 text-center">
				<Music class="mb-3 h-8 w-8 text-slate-500" />
				<p class="text-sm font-semibold text-white">Playlist vazia</p>
				<p class="mt-1 text-xs text-slate-400">Adicione arquivos de áudio da sua workspace para começar a ouvir.</p>
				{#if canWrite}
					<button
						type="button"
						onclick={openAddTracksModal}
						class="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-accent-600 px-4 py-2 text-xs font-semibold text-white hover:bg-accent-500"
					>
						<Plus class="h-3.5 w-3.5" />
						Adicionar áudios
					</button>
				{/if}
			</div>
		{:else}
			<div role="list" class="overflow-hidden rounded-2xl border border-[#1f2d45] bg-[#131c2e]">
				<div class="divide-y divide-[#1a253a]">
					{#each playlistTracks as track, idx (track.id)}
						{@const isCurrent = currentTrack?.id === track.id}
						<div
							role="listitem"
							oncontextmenu={(e) => onOpenContextMenu(e, track)}
							class="group flex items-center justify-between gap-3 px-3.5 py-2.5 transition-colors {isCurrent
								? 'bg-accent-500/15'
								: 'hover:bg-[#19243a]'}"
						>
							<button
								type="button"
								onclick={() => (isCurrent ? togglePlay() : playQueue(playlistTracks, idx))}
								class="flex min-w-0 flex-1 items-center gap-3 text-left"
							>
								<div
									class="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-xs font-mono {isCurrent
										? 'bg-accent-600 text-white'
										: 'bg-[#0e1525] text-slate-400 group-hover:bg-accent-600/20 group-hover:text-accent-300'}"
								>
									{#if isCurrent && isPlaying}
										<Pause class="h-3.5 w-3.5" />
									{:else}
										<Play class="ml-0.5 h-3.5 w-3.5" />
									{/if}
								</div>
								<div class="min-w-0 flex-1">
									<p class="truncate text-xs font-semibold sm:text-sm {isCurrent ? 'text-accent-300' : 'text-white'}">
										{track.name}
									</p>
									<p class="truncate text-[11px] text-slate-400">
										{formatBytes(track.size_bytes)} • {formatDate(track.updated_at)}
									</p>
								</div>
							</button>
							{#if canWrite}
								<button
									type="button"
									onclick={() => removeTrackFromPlaylist(track)}
									class="rounded-lg p-1.5 text-slate-400 opacity-70 hover:bg-rose-500/20 hover:text-rose-300 hover:opacity-100"
									title="Remover da playlist"
								>
									<X class="h-4 w-4" />
								</button>
							{/if}
						</div>
					{/each}
				</div>
			</div>
		{/if}
	{:else}
		<!-- ==================== PLAYLISTS SHELF ==================== -->
		<section>
			<div class="mb-2.5 flex items-center justify-between gap-2">
				<div class="flex items-center gap-2">
					<ListMusic class="h-4 w-4 text-accent-400" />
					<h2 class="text-sm font-semibold text-white">Playlists</h2>
					<span class="rounded-md bg-[#131c2e] px-2 py-0.5 text-[11px] text-slate-400">
						{playlists.length}
					</span>
				</div>
				{#if canWrite}
					<button
						type="button"
						onclick={openCreateModal}
						class="inline-flex items-center gap-1.5 rounded-xl bg-accent-600 px-3 py-1.5 text-xs font-semibold text-white shadow hover:bg-accent-500"
					>
						<Plus class="h-3.5 w-3.5" />
						Nova Playlist
					</button>
				{/if}
			</div>

			{#if loadingPlaylists}
				<div class="py-6 text-xs text-slate-400">Carregando playlists...</div>
			{:else if playlists.length === 0}
				<div class="flex flex-col items-start justify-between gap-3 rounded-2xl border border-dashed border-[#233047] bg-[#0e1525]/50 p-4 sm:flex-row sm:items-center">
					<div class="flex items-center gap-3">
						<div class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#131c2e] text-accent-400">
							<ListMusic class="h-5 w-5" />
						</div>
						<div>
							<p class="text-xs font-semibold text-white sm:text-sm">Nenhuma playlist criada ainda</p>
							<p class="text-[11px] text-slate-400">
								Crie playlists para organizar e ouvir seus áudios em sequência.
							</p>
						</div>
					</div>
					{#if canWrite}
						<button
							type="button"
							onclick={openCreateModal}
							class="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-accent-500/40 bg-accent-500/15 px-3 py-1.5 text-xs font-semibold text-accent-300 hover:bg-accent-500/25"
						>
							<Plus class="h-3.5 w-3.5" />
							Criar playlist
						</button>
					{/if}
				</div>
			{:else}
				<div class="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
					{#each playlists as pl (pl.id)}
						<!-- svelte-ignore a11y_click_events_have_key_events -->
						<div
							onclick={() => openPlaylist(pl)}
							role="button"
							tabindex="0"
							class="group flex cursor-pointer items-center justify-between gap-3 rounded-2xl border border-[#1f2d45] bg-[#131c2e] p-3 transition-colors hover:border-accent-500/45 hover:bg-[#172238]"
						>
							<div class="flex min-w-0 items-center gap-3">
								<button
									type="button"
									onclick={(e) => {
										e.stopPropagation();
										playPlaylistById(pl);
									}}
									class="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-accent-500/15 text-accent-400 transition group-hover:bg-accent-600 group-hover:text-white"
									title="Reproduzir playlist"
								>
									<Play class="ml-0.5 h-5 w-5" />
								</button>
								<div class="min-w-0">
									<p class="truncate text-sm font-semibold text-white">{pl.name}</p>
									<p class="truncate text-[11px] text-slate-400">
										{pl.track_count} {pl.track_count === 1 ? 'áudio' : 'áudios'}
										{#if pl.total_size_bytes > 0} • {formatBytes(pl.total_size_bytes)}{/if}
									</p>
								</div>
							</div>
							{#if canWrite}
								<div class="flex shrink-0 items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100">
									<button
										type="button"
										onclick={(e) => {
											e.stopPropagation();
											openEditModal(pl);
										}}
										class="rounded-lg p-1.5 text-slate-400 hover:bg-[#22304c] hover:text-white"
										title="Editar"
									>
										<Pencil class="h-3.5 w-3.5" />
									</button>
									<button
										type="button"
										onclick={(e) => {
											e.stopPropagation();
											deletePlaylist(pl);
										}}
										class="rounded-lg p-1.5 text-slate-400 hover:bg-rose-500/20 hover:text-rose-300"
										title="Excluir"
									>
										<Trash2 class="h-3.5 w-3.5" />
									</button>
								</div>
							{/if}
						</div>
					{/each}
				</div>
			{/if}
		</section>

		<!-- ==================== ALL WORKSPACE AUDIOS ==================== -->
		<section class="flex-1">
			<div class="mb-2.5 flex items-center justify-between gap-2">
				<div class="flex items-center gap-2">
					<Music class="h-4 w-4 text-sky-400" />
					<h2 class="text-sm font-semibold text-white">Todos os Áudios</h2>
					<span class="rounded-md bg-[#131c2e] px-2 py-0.5 text-[11px] text-slate-400">
						{allAudios.length}
					</span>
				</div>
				{#if allAudios.length > 0}
					<button
						type="button"
						onclick={() => playQueue(allAudios, 0)}
						class="inline-flex items-center gap-1.5 rounded-xl border border-[#233047] bg-[#131c2e] px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-[#19253c]"
					>
						<Play class="h-3 w-3 text-accent-400" />
						Tocar todos
					</button>
				{/if}
			</div>

			{#if allAudios.length === 0}
				<div class="flex flex-col items-center justify-center rounded-2xl border border-dashed border-[#233047] bg-[#0e1525]/50 px-4 py-14 text-center">
					<Music class="mb-3 h-8 w-8 text-slate-500" />
					<h3 class="text-sm font-semibold text-white">Nenhum áudio encontrado</h3>
					<p class="mt-1 text-xs text-slate-400">
						Envie arquivos .mp3, .wav, .ogg, .flac ou .m4a na sua workspace para ouvi-los e montar playlists aqui.
					</p>
				</div>
			{:else}
				<div role="list" class="overflow-hidden rounded-2xl border border-[#1f2d45] bg-[#131c2e]">
					<div class="divide-y divide-[#1a253a]">
						{#each allAudios as audio, idx (audio.id)}
							{@const isCurrent = currentTrack?.id === audio.id}
							<div
								role="listitem"
								oncontextmenu={(e) => onOpenContextMenu(e, audio)}
								class="group flex items-center justify-between gap-3 px-3.5 py-2.5 transition-colors {isCurrent
									? 'bg-accent-500/15'
									: 'hover:bg-[#19243a]'}"
							>
								<button
									type="button"
									onclick={() => (isCurrent ? togglePlay() : playQueue(allAudios, idx))}
									class="flex min-w-0 flex-1 items-center gap-3 text-left"
								>
									<div
										class="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg {isCurrent
											? 'bg-accent-600 text-white'
											: 'bg-[#0e1525] text-sky-400 group-hover:bg-accent-600/20 group-hover:text-accent-300'}"
									>
										{#if isCurrent && isPlaying}
											<Pause class="h-3.5 w-3.5" />
										{:else}
											<Play class="ml-0.5 h-3.5 w-3.5" />
										{/if}
									</div>
									<div class="min-w-0 flex-1">
										<p class="truncate text-xs font-semibold sm:text-sm {isCurrent ? 'text-accent-300' : 'text-white'}">
											{audio.name}
										</p>
										<p class="truncate text-[11px] text-slate-400">
											{formatBytes(audio.size_bytes)} • {formatDate(audio.updated_at)}
										</p>
									</div>
								</button>

								{#if canWrite}
									<button
										type="button"
										onclick={() => onAddNodeToPlaylist(audio)}
										class="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[#233047] bg-[#0e1525] px-2.5 py-1 text-[11px] font-medium text-slate-300 hover:border-accent-500/40 hover:text-white"
										title="Adicionar à playlist"
									>
										<Plus class="h-3 w-3 text-accent-400" />
										<span class="hidden sm:inline">Playlist</span>
									</button>
								{/if}
							</div>
						{/each}
					</div>
				</div>
			{/if}
		</section>
	{/if}
</div>

<!-- Sticky Continuous Audio Player Bar -->
{#if currentTrack}
	<div class="sticky right-0 bottom-0 left-0 z-20 rounded-2xl border border-[#233047] bg-[#111929]/95 px-4 py-3 shadow-2xl">
		<audio
			bind:this={audioEl}
			src={currentTrackUrl}
			onplay={() => (isPlaying = true)}
			onpause={() => (isPlaying = false)}
			ontimeupdate={() => (currentTime = audioEl?.currentTime || 0)}
			onloadedmetadata={() => (duration = audioEl?.duration || 0)}
			onended={playNext}
			class="hidden"
		></audio>

		<div class="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
			<div class="flex min-w-0 items-center gap-2.5 sm:w-56">
				<div class="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-accent-500/15 text-accent-400">
					<Music class="h-4 w-4" />
				</div>
				<div class="min-w-0">
					<p class="truncate text-xs font-semibold text-white">{currentTrack.name}</p>
					<p class="text-[10px] text-slate-400">
						Faixa {queueIndex + 1} de {queue.length}
					</p>
				</div>
			</div>

			<div class="flex flex-1 flex-col items-center gap-1">
				<div class="flex items-center gap-2">
					<button
						type="button"
						onclick={() => (isShuffled = !isShuffled)}
						class="rounded-lg p-1.5 transition {isShuffled ? 'text-accent-400' : 'text-slate-400 hover:text-white'}"
						title="Aleatório"
					>
						<Shuffle class="h-3.5 w-3.5" />
					</button>
					<button
						type="button"
						onclick={playPrev}
						class="rounded-lg p-1.5 text-slate-300 hover:bg-[#19253c] hover:text-white"
						title="Anterior"
					>
						<SkipBack class="h-4 w-4" />
					</button>
					<button
						type="button"
						onclick={togglePlay}
						class="flex h-8 w-8 items-center justify-center rounded-full bg-accent-600 text-white shadow hover:bg-accent-500"
						title={isPlaying ? 'Pausar' : 'Reproduzir'}
					>
						{#if isPlaying}
							<Pause class="h-4 w-4" />
						{:else}
							<Play class="ml-0.5 h-4 w-4" />
						{/if}
					</button>
					<button
						type="button"
						onclick={playNext}
						class="rounded-lg p-1.5 text-slate-300 hover:bg-[#19253c] hover:text-white"
						title="Próxima"
					>
						<SkipForward class="h-4 w-4" />
					</button>
					<button
						type="button"
						onclick={() => (isLooping = !isLooping)}
						class="rounded-lg p-1.5 transition {isLooping ? 'text-accent-400' : 'text-slate-400 hover:text-white'}"
						title="Repetir playlist"
					>
						<Repeat class="h-3.5 w-3.5" />
					</button>
				</div>
				<div class="flex w-full max-w-md items-center gap-2 text-[10px] font-mono text-slate-400">
					<span>{formatTime(currentTime)}</span>
					<input
						type="range"
						min="0"
						max={duration || 1}
						step="0.1"
						value={currentTime}
						oninput={(e) => {
							const v = Number(e.currentTarget.value);
							currentTime = v;
							if (audioEl) audioEl.currentTime = v;
						}}
						class="h-1 flex-1 cursor-pointer accent-accent-500"
					/>
					<span>{formatTime(duration)}</span>
				</div>
			</div>

			<div class="hidden items-center gap-2 sm:flex">
				<button
					type="button"
					onclick={() => {
						muted = !muted;
						if (audioEl) audioEl.muted = muted;
					}}
					class="text-slate-300 hover:text-white"
				>
					{#if muted || volume === 0}
						<VolumeX class="h-4 w-4" />
					{:else}
						<Volume2 class="h-4 w-4" />
					{/if}
				</button>
				<input
					type="range"
					min="0"
					max="1"
					step="0.05"
					value={muted ? 0 : volume}
					oninput={(e) => {
						volume = Number(e.currentTarget.value);
						muted = volume === 0;
						if (audioEl) {
							audioEl.volume = volume;
							audioEl.muted = muted;
						}
					}}
					class="w-20 cursor-pointer accent-accent-500"
				/>
			</div>
		</div>
	</div>
{/if}

<!-- Create / Edit Playlist Modal -->
{#if showPlaylistModal}
	<div class="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
		<form
			onsubmit={submitPlaylist}
			class="w-full max-w-md rounded-2xl border border-[#233047] bg-[#131c2e] p-5 shadow-2xl"
		>
			<div class="mb-4 flex items-center justify-between">
				<h3 class="text-base font-semibold text-white">
					{editingPlaylist ? 'Editar Playlist' : 'Nova Playlist'}
				</h3>
				<button
					type="button"
					onclick={() => (showPlaylistModal = false)}
					class="rounded-lg p-1 text-slate-400 hover:bg-[#1b273d] hover:text-white"
				>
					<X class="h-4 w-4" />
				</button>
			</div>

			<div class="space-y-3">
				<div>
					<label class="mb-1 block text-xs font-medium text-slate-300" for="playlist-name">
						Nome da playlist
					</label>
					<input
						id="playlist-name"
						type="text"
						required
						maxlength="160"
						bind:value={formName}
						placeholder="Ex.: Favoritas, Treino, Relax..."
						class="w-full rounded-xl border border-[#233047] bg-[#0b101b] px-3.5 py-2.5 text-sm text-white outline-none focus:border-accent-500"
					/>
				</div>
				<div>
					<label class="mb-1 block text-xs font-medium text-slate-300" for="playlist-desc">
						Descrição (opcional)
					</label>
					<textarea
						id="playlist-desc"
						rows="2"
						maxlength="500"
						bind:value={formDescription}
						placeholder="Descrição opcional..."
						class="w-full resize-none rounded-xl border border-[#233047] bg-[#0b101b] px-3.5 py-2.5 text-sm text-white outline-none focus:border-accent-500"
					></textarea>
				</div>
			</div>

			<div class="mt-5 flex justify-end gap-2">
				<button
					type="button"
					onclick={() => (showPlaylistModal = false)}
					class="rounded-xl border border-[#233047] px-4 py-2 text-xs font-medium text-slate-300 hover:bg-[#19253b]"
				>
					Cancelar
				</button>
				<button
					type="submit"
					disabled={savingPlaylist}
					class="rounded-xl bg-accent-600 px-4 py-2 text-xs font-semibold text-white hover:bg-accent-500 disabled:opacity-50"
				>
					{savingPlaylist ? 'Salvando...' : editingPlaylist ? 'Salvar' : 'Criar playlist'}
				</button>
			</div>
		</form>
	</div>
{/if}

<!-- Add Tracks Picker Modal -->
{#if showAddTracksModal && activePlaylist}
	<div class="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4">
		<div class="flex max-h-[82dvh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-[#233047] bg-[#131c2e] shadow-2xl">
			<div class="flex items-center justify-between border-b border-[#1f2d45] px-4 py-3.5">
				<div>
					<h3 class="text-sm font-semibold text-white">Adicionar áudios em "{activePlaylist.name}"</h3>
					<p class="text-[11px] text-slate-400">Selecione os áudios desta workspace.</p>
				</div>
				<button
					type="button"
					onclick={() => (showAddTracksModal = false)}
					class="rounded-lg p-1 text-slate-400 hover:bg-[#1b273d] hover:text-white"
				>
					<X class="h-4 w-4" />
				</button>
			</div>

			<div class="border-b border-[#1f2d45] bg-[#0e1525] px-4 py-2.5">
				<div class="relative">
					<Search class="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
					<input
						type="text"
						bind:value={pickerSearch}
						placeholder="Buscar áudio..."
						class="w-full rounded-xl border border-[#233047] bg-[#0b101b] py-1.5 pr-3 pl-8 text-xs text-white placeholder-slate-500 outline-none focus:border-accent-500"
					/>
				</div>
			</div>

			<div class="min-h-0 flex-1 overflow-y-auto p-3">
				{#if filteredPickerAudios.length === 0}
					<div class="py-10 text-center text-xs text-slate-400">
						Nenhum áudio disponível nesta workspace.
					</div>
				{:else}
					<div class="space-y-1">
						{#each filteredPickerAudios as item (item.id)}
							{@const alreadyIn = playlistTrackIds.has(item.id)}
							{@const selected = pickerSelected.has(item.id)}
							<button
								type="button"
								disabled={alreadyIn}
								onclick={() => togglePickerTrack(item.id)}
								class="flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left transition {alreadyIn
									? 'cursor-default opacity-50'
									: selected
										? 'bg-accent-500/20 ring-1 ring-accent-500/50'
										: 'hover:bg-[#19253c]'}"
							>
								<div
									class="flex h-5 w-5 shrink-0 items-center justify-center rounded-md border {alreadyIn || selected
										? 'border-accent-500 bg-accent-500 text-white'
										: 'border-slate-600'}"
								>
									{#if alreadyIn || selected}
										<Check class="h-3 w-3" />
									{/if}
								</div>
								<div class="min-w-0 flex-1">
									<p class="truncate text-xs font-medium text-white">{item.name}</p>
									<p class="text-[10px] text-slate-400">
										{formatBytes(item.size_bytes)} {alreadyIn ? '• Já na playlist' : ''}
									</p>
								</div>
							</button>
						{/each}
					</div>
				{/if}
			</div>

			<div class="flex items-center justify-between border-t border-[#1f2d45] bg-[#0e1525] px-4 py-3">
				<span class="text-xs text-slate-400">
					{pickerSelected.size} {pickerSelected.size === 1 ? 'selecionado' : 'selecionados'}
				</span>
				<div class="flex gap-2">
					<button
						type="button"
						onclick={() => (showAddTracksModal = false)}
						class="rounded-xl border border-[#233047] px-3 py-1.5 text-xs text-slate-300 hover:bg-[#19253b]"
					>
						Cancelar
					</button>
					<button
						type="button"
						disabled={pickerSelected.size === 0 || addingTracks}
						onclick={confirmAddTracks}
						class="rounded-xl bg-accent-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-accent-500 disabled:opacity-50"
					>
						{addingTracks ? 'Adicionando...' : `Adicionar (${pickerSelected.size})`}
					</button>
				</div>
			</div>
		</div>
	</div>
{/if}
