<script lang="ts">
	import type { MemoryAlbumSummary, StorageNode } from '$lib/types';
	import { toast } from '$lib/stores/toast.svelte';
	import LazyThumb from '$lib/components/explorer/LazyThumb.svelte';
	import { Images, Plus, X, Loader2 } from 'lucide-svelte';

	interface Props {
		nodes: StorageNode[];
		workspaceId: string;
		onClose: () => void;
	}

	let { nodes, workspaceId, onClose }: Props = $props();

	let albums = $state<MemoryAlbumSummary[]>([]);
	let loading = $state(true);
	let busy = $state(false);
	let newAlbumName = $state('');

	async function loadAlbums() {
		loading = true;
		try {
			const res = await fetch(`/api/albums?workspaceId=${encodeURIComponent(workspaceId)}`);
			const payload = await res.json();
			if (res.ok) albums = payload.albums || [];
		} catch {
			toast.error('Erro ao carregar álbuns.');
		} finally {
			loading = false;
		}
	}

	$effect(() => {
		void workspaceId;
		void loadAlbums();
	});

	async function addToExistingAlbum(album: MemoryAlbumSummary) {
		if (busy) return;
		busy = true;
		try {
			const res = await fetch(`/api/albums/${album.id}/items`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ nodeIds: nodes.map((n) => n.id) })
			});
			const payload = await res.json();
			if (!res.ok) {
				toast.error(payload.error || 'Erro ao adicionar ao álbum.');
				return;
			}
			toast.success(
				payload.addedCount === 0
					? `Os itens já estavam em "${album.name}".`
					: payload.addedCount === 1
						? `1 item adicionado ao álbum "${album.name}"!`
						: `${payload.addedCount} itens adicionados ao álbum "${album.name}"!`
			);
			onClose();
		} finally {
			busy = false;
		}
	}

	async function createAndAdd(e: SubmitEvent) {
		e.preventDefault();
		if (!newAlbumName.trim() || busy) return;
		busy = true;
		try {
			const res = await fetch('/api/albums', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					workspaceId,
					name: newAlbumName.trim(),
					initialNodeIds: nodes.map((n) => n.id)
				})
			});
			const payload = await res.json();
			if (!res.ok) {
				toast.error(payload.error || 'Erro ao criar álbum.');
				return;
			}
			toast.success(
				`Álbum "${payload.album.name}" criado com ${nodes.length} ${nodes.length === 1 ? 'item' : 'itens'}!`
			);
			onClose();
		} finally {
			busy = false;
		}
	}
</script>

<!-- svelte-ignore a11y_click_events_have_key_events -->
<div
	class="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
	onclick={(e) => {
		if (e.target === e.currentTarget) onClose();
	}}
	role="dialog"
	aria-modal="true"
	tabindex="-1"
>
	<div class="flex max-h-[82dvh] w-full max-w-md flex-col overflow-hidden rounded-2xl border border-[#233047] bg-[#131c2e] shadow-2xl">
		<div class="flex items-center justify-between border-b border-[#1f2d45] px-5 py-3.5">
			<div class="min-w-0">
				<h3 class="truncate text-sm font-semibold text-white sm:text-base">
					Adicionar ao álbum
				</h3>
				<p class="truncate text-[11px] text-slate-400">
					{nodes.length === 1 ? nodes[0].name : `${nodes.length} fotos/vídeos selecionados`}
				</p>
			</div>
			<button
				type="button"
				onclick={onClose}
				class="rounded-lg p-1 text-slate-400 hover:bg-[#1b273d] hover:text-white"
				aria-label="Fechar"
			>
				<X class="h-4 w-4" />
			</button>
		</div>

		<!-- Quick create new album -->
		<form onsubmit={createAndAdd} class="flex items-center gap-2 border-b border-[#1f2d45] bg-[#0e1525] px-4 py-3">
			<input
				type="text"
				bind:value={newAlbumName}
				maxlength="160"
				placeholder="Criar novo álbum..."
				class="min-w-0 flex-1 rounded-xl border border-[#233047] bg-[#0b101b] px-3 py-2 text-xs text-white placeholder-slate-500 outline-none focus:border-accent-500"
			/>
			<button
				type="submit"
				disabled={!newAlbumName.trim() || busy}
				class="inline-flex shrink-0 items-center gap-1 rounded-xl bg-accent-600 px-3 py-2 text-xs font-semibold text-white hover:bg-accent-500 disabled:opacity-50"
			>
				<Plus class="h-3.5 w-3.5" />
				Criar
			</button>
		</form>

		<!-- Existing albums list -->
		<div class="min-h-0 flex-1 overflow-y-auto p-3">
			{#if loading}
				<div class="flex items-center justify-center py-10 text-xs text-slate-400">
					<Loader2 class="mr-2 h-4 w-4 animate-spin text-accent-400" />
					Carregando álbuns...
				</div>
			{:else if albums.length === 0}
				<div class="py-10 text-center text-xs text-slate-400">
					Nenhum álbum criado ainda. Crie um novo acima!
				</div>
			{:else}
				<div class="space-y-1.5">
					{#each albums as album (album.id)}
						<button
							type="button"
							disabled={busy}
							onclick={() => addToExistingAlbum(album)}
							class="flex w-full items-center gap-3 rounded-xl border border-transparent bg-[#0e1525]/70 p-2 text-left transition hover:border-accent-500/40 hover:bg-[#19253c] disabled:opacity-50"
						>
							<div class="h-11 w-11 shrink-0 overflow-hidden rounded-lg bg-[#0b101b]">
								{#if album.cover_node_id}
									<LazyThumb
										src="/api/files/{album.cover_node_id}/thumb?v={encodeURIComponent(album.cover_updated_at || album.updated_at)}"
										alt={album.name}
										type="file"
										mime="image/jpeg"
										name={album.name}
									/>
								{:else}
									<div class="flex h-full w-full items-center justify-center text-slate-600">
										<Images class="h-5 w-5" />
									</div>
								{/if}
							</div>
							<div class="min-w-0 flex-1">
								<p class="truncate text-xs font-semibold text-white sm:text-sm">{album.name}</p>
								<p class="truncate text-[11px] text-slate-400">
									{album.item_count} {album.item_count === 1 ? 'item' : 'itens'}
								</p>
							</div>
						</button>
					{/each}
				</div>
			{/if}
		</div>
	</div>
</div>
