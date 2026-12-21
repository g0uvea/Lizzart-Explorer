<script lang="ts">
	import { AlertTriangle, FileText, X } from 'lucide-svelte';

	interface Props {
		duplicateCount: number;
		totalCount: number;
		conflictNames: string[];
		onResolve: (action: 'overwrite' | 'copy' | 'cancel') => void;
	}

	let { duplicateCount, totalCount, conflictNames, onResolve }: Props = $props();

	const MAX_VISIBLE_NAMES = 50;
	let visibleNames = $derived(conflictNames.slice(0, MAX_VISIBLE_NAMES));
	let remainingCount = $derived(Math.max(0, conflictNames.length - MAX_VISIBLE_NAMES));
	let nonDuplicateCount = $derived(Math.max(0, totalCount - duplicateCount));

	function handleKeydown(e: KeyboardEvent) {
		if (e.key === 'Escape') {
			e.preventDefault();
			onResolve('cancel');
		}
	}
</script>

<svelte:window onkeydown={handleKeydown} />

<div
	class="fixed inset-0 z-[100] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
	onclick={(e) => {
		if (e.target === e.currentTarget) onResolve('cancel');
	}}
	onkeydown={(e) => {
		if (e.key === 'Escape') onResolve('cancel');
	}}
	tabindex="-1"
	role="dialog"
	aria-modal="true"
	aria-labelledby="upload-conflict-title"
>
	<div class="w-full max-w-lg overflow-hidden rounded-2xl border border-[#233047] bg-[#111929] shadow-2xl">
		<div class="flex items-start gap-3.5 p-5">
			<div class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-500/15 text-amber-400 ring-1 ring-amber-500/30">
				<AlertTriangle class="h-5 w-5" />
			</div>

			<div class="min-w-0 flex-1">
				<div class="flex items-start justify-between gap-2">
					<h3 id="upload-conflict-title" class="text-base font-semibold text-white">
						{duplicateCount === 1
							? '1 arquivo repetido encontrado'
							: `${duplicateCount} arquivos repetidos encontrados`}
					</h3>
					<button
						type="button"
						onclick={() => onResolve('cancel')}
						class="-mt-1 -mr-1 rounded-lg p-1.5 text-slate-400 transition hover:bg-[#19253c] hover:text-white"
						aria-label="Fechar"
					>
						<X class="h-4 w-4" />
					</button>
				</div>

				<p class="mt-1.5 text-sm leading-relaxed text-slate-300">
					{#if duplicateCount === 1}
						Já existe <strong class="text-white">1 arquivo</strong> com o mesmo nome neste local.
					{:else}
						Já existem <strong class="text-white">{duplicateCount} arquivos</strong> com o mesmo nome neste local.
					{/if}
					{#if nonDuplicateCount > 0}
						{nonDuplicateCount === 1
							? 'O outro arquivo novo será enviado normalmente.'
							: `Os outros ${nonDuplicateCount} arquivos novos serão enviados normalmente.`}
					{/if}
				</p>

				{#if visibleNames.length > 0}
					<div class="mt-3 max-h-40 overflow-y-auto rounded-xl border border-[#1f2d45] bg-[#0b101b] p-2">
						<ul class="space-y-1">
							{#each visibleNames as name, idx (`${idx}-${name}`)}
								<li class="flex items-center gap-2 rounded-lg px-2 py-1 text-xs text-slate-300">
									<FileText class="h-3.5 w-3.5 shrink-0 text-amber-400/80" />
									<span class="truncate" title={name}>{name}</span>
								</li>
							{/each}
						</ul>
						{#if remainingCount > 0}
							<p class="px-2 pt-1.5 text-[11px] font-medium text-slate-400">
								+ {remainingCount} outro(s)...
							</p>
						{/if}
					</div>
				{/if}

				<p class="mt-3 text-xs text-slate-400">
					Escolha se deseja sobrescrever os arquivos existentes, enviá-los como cópias (ex.: <span class="font-mono text-slate-300">nome (cópia).ext</span>) ou cancelar o envio.
				</p>
			</div>
		</div>

		<div class="flex flex-wrap items-center justify-end gap-2 border-t border-[#1f2d45] bg-[#0e1525] px-5 py-3.5">
			<button
				type="button"
				onclick={() => onResolve('cancel')}
				class="rounded-xl border border-[#233047] bg-[#131c2e] px-4 py-2 text-xs font-medium text-slate-200 transition hover:bg-[#1b273e]"
			>
				Cancelar
			</button>
			<button
				type="button"
				onclick={() => onResolve('copy')}
				class="rounded-xl border border-accent-500/40 bg-accent-500/15 px-4 py-2 text-xs font-semibold text-accent-300 transition hover:bg-accent-500/25"
			>
				Enviar como cópias
			</button>
			<button
				type="button"
				onclick={() => onResolve('overwrite')}
				class="rounded-xl bg-amber-700 px-4 py-2 text-xs font-semibold text-white transition hover:bg-amber-600"
			>
				Sobrescrever todos
			</button>
		</div>
	</div>
</div>
