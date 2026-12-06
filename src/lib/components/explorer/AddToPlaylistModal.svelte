<script lang="ts">
	import type { AudioPlaylistSummary, StorageNode } from '$lib/types';
	import { toast } from '$lib/stores/toast.svelte';
	import { ListMusic, Plus, X, Loader2 } from 'lucide-svelte';

	interface Props {
		nodes: StorageNode[];
		workspaceId: string;
		onClose: () => void;
	}

	let { nodes, workspaceId, onClose }: Props = $props();

	let playlists = $state<AudioPlaylistSummary[]>([]);
	let loading = $state(true);
	let busy = $state(false);
	let newName = $state('');

	async function loadPlaylists() {
		loading = true;
		try {
			const res = await fetch(`/api/playlists?workspaceId=${encodeURIComponent(workspaceId)}`);
			const payload = await res.json();
			if (res.ok) playlists = payload.playlists || [];
		} catch {
			toast.error('Erro ao carregar playlists.');
		} finally {
			loading = false;
		}
	}

	$effect(() => {
		void workspaceId;
		void loadPlaylists();
	});

	async function addToExisting(pl: AudioPlaylistSummary) {
		if (busy) return;
		busy = true;
		try {
			const res = await fetch(`/api/playlists/${pl.id}/items`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ nodeIds: nodes.map((n) => n.id) })
			});
			const payload = await res.json();
			if (!res.ok) {
				toast.error(payload.error || 'Erro ao adicionar à playlist.');
				return;
			}
			toast.success(
				payload.addedCount === 0
					? `Já estava na playlist "${pl.name}".`
					: `Adicionado à playlist "${pl.name}"!`
			);
			onClose();
		} finally {
			busy = false;
		}
	}

	async function createAndAdd(e: SubmitEvent) {
		e.preventDefault();
		if (!newName.trim() || busy) return;
		busy = true;
		try {
			const res = await fetch('/api/playlists', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					workspaceId,
					name: newName.trim(),
					initialNodeIds: nodes.map((n) => n.id)
				})
			});
			const payload = await res.json();
			if (!res.ok) {
				toast.error(payload.error || 'Erro ao criar playlist.');
				return;
			}
			toast.success(`Playlist "${payload.playlist.name}" criada!`);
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
				<h3 class="truncate text-sm font-semibold text-white">Adicionar à playlist</h3>
				<p class="truncate text-[11px] text-slate-400">
					{nodes.length === 1 ? nodes[0].name : `${nodes.length} áudios selecionados`}
				</p>
			</div>
			<button
				type="button"
				onclick={onClose}
				class="rounded-lg p-1 text-slate-400 hover:bg-[#1b273d] hover:text-white"
			>
				<X class="h-4 w-4" />
			</button>
		</div>

		<form onsubmit={createAndAdd} class="flex items-center gap-2 border-b border-[#1f2d45] bg-[#0e1525] px-4 py-3">
			<input
				type="text"
				bind:value={newName}
				maxlength="160"
				placeholder="Criar nova playlist..."
				class="min-w-0 flex-1 rounded-xl border border-[#233047] bg-[#0b101b] px-3 py-2 text-xs text-white placeholder-slate-500 outline-none focus:border-accent-500"
			/>
			<button
				type="submit"
				disabled={!newName.trim() || busy}
				class="inline-flex shrink-0 items-center gap-1 rounded-xl bg-accent-600 px-3 py-2 text-xs font-semibold text-white hover:bg-accent-500 disabled:opacity-50"
			>
				<Plus class="h-3.5 w-3.5" />
				Criar
			</button>
		</form>

		<div class="min-h-0 flex-1 overflow-y-auto p-3">
			{#if loading}
				<div class="flex items-center justify-center py-10 text-xs text-slate-400">
					<Loader2 class="mr-2 h-4 w-4 animate-spin text-accent-400" />
					Carregando playlists...
				</div>
			{:else if playlists.length === 0}
				<div class="py-10 text-center text-xs text-slate-400">
					Nenhuma playlist criada ainda. Crie uma nova acima!
				</div>
			{:else}
				<div class="space-y-1.5">
					{#each playlists as pl (pl.id)}
						<button
							type="button"
							disabled={busy}
							onclick={() => addToExisting(pl)}
							class="flex w-full items-center gap-3 rounded-xl border border-transparent bg-[#0e1525]/70 p-2.5 text-left transition hover:border-accent-500/40 hover:bg-[#19253c] disabled:opacity-50"
						>
							<div class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-accent-500/15 text-accent-400">
								<ListMusic class="h-5 w-5" />
							</div>
							<div class="min-w-0 flex-1">
								<p class="truncate text-xs font-semibold text-white sm:text-sm">{pl.name}</p>
								<p class="truncate text-[11px] text-slate-400">
									{pl.track_count} {pl.track_count === 1 ? 'áudio' : 'áudios'}
								</p>
							</div>
						</button>
					{/each}
				</div>
			{/if}
		</div>
	</div>
</div>
