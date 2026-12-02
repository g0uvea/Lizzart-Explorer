<script lang="ts">
	import { dialog } from '$lib/stores/dialog.svelte';
	import { AlertTriangle, AlertCircle, Info, CheckCircle2, X } from 'lucide-svelte';

	let req = $derived(dialog.current);

	function handleKeydown(e: KeyboardEvent) {
		if (!req) return;
		if (e.key === 'Escape') {
			e.preventDefault();
			dialog.close(false);
		} else if (e.key === 'Enter') {
			e.preventDefault();
			dialog.close(true);
		}
	}
</script>

<svelte:window onkeydown={handleKeydown} />

{#if req}
	<div
		class="fixed inset-0 z-[100] flex items-center justify-center bg-black/75 p-4"
		onclick={(e) => {
			if (e.target === e.currentTarget) dialog.close(false);
		}}
		onkeydown={(e) => {
			if (e.key === 'Escape') dialog.close(false);
		}}
		tabindex="-1"
		role="dialog"
		aria-modal="true"
		aria-labelledby="lizzart-dialog-title"
	>
		<div class="w-full max-w-md overflow-hidden rounded-2xl border border-[#233047] bg-[#111929] shadow-2xl">
			<div class="flex items-start gap-3.5 p-5">
				<div
					class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl {req.variant === 'danger' || req.variant === 'error'
						? 'bg-rose-500/15 text-rose-400 ring-1 ring-rose-500/30'
						: req.variant === 'warning'
							? 'bg-amber-500/15 text-amber-400 ring-1 ring-amber-500/30'
							: req.variant === 'success'
								? 'bg-emerald-500/15 text-emerald-400 ring-1 ring-emerald-500/30'
								: 'bg-accent-500/15 text-accent-400 ring-1 ring-accent-500/30'}"
				>
					{#if req.variant === 'danger' || req.variant === 'warning'}
						<AlertTriangle class="h-5 w-5" />
					{:else if req.variant === 'error'}
						<AlertCircle class="h-5 w-5" />
					{:else if req.variant === 'success'}
						<CheckCircle2 class="h-5 w-5" />
					{:else}
						<Info class="h-5 w-5" />
					{/if}
				</div>

				<div class="min-w-0 flex-1">
					<div class="flex items-start justify-between gap-2">
						<h3 id="lizzart-dialog-title" class="text-base font-semibold text-white">
							{req.title}
						</h3>
						<button
							type="button"
							onclick={() => dialog.close(false)}
							class="-mt-1 -mr-1 rounded-lg p-1.5 text-slate-400 transition hover:bg-[#19253c] hover:text-white"
							aria-label="Fechar"
						>
							<X class="h-4 w-4" />
						</button>
					</div>
					<p class="mt-1.5 text-sm leading-relaxed text-slate-300">
						{req.message}
					</p>
				</div>
			</div>

			<div class="flex items-center justify-end gap-2 border-t border-[#1f2d45] bg-[#0e1525] px-5 py-3.5">
				{#if req.mode === 'confirm'}
					<button
						type="button"
						onclick={() => dialog.close(false)}
						class="rounded-xl border border-[#233047] bg-[#131c2e] px-4 py-2 text-xs font-medium text-slate-200 transition hover:bg-[#1b273e]"
					>
						{req.cancelText}
					</button>
				{/if}
				<button
					type="button"
					onclick={() => dialog.close(true)}
					class="rounded-xl px-4 py-2 text-xs font-semibold text-white transition {req.variant === 'danger' || req.variant === 'error'
						? 'bg-rose-600 hover:bg-rose-700'
						: req.variant === 'warning'
							? 'bg-amber-700 hover:bg-amber-800'
							: 'bg-accent-600 hover:bg-accent-700'}"
				>
					{req.confirmText}
				</button>
			</div>
		</div>
	</div>
{/if}
