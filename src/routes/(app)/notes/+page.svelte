<script lang="ts">
	import type { NoteRecord, StorageNode } from '$lib/types';
	import { workspaceStore } from '$lib/stores/workspace.svelte';
	import { quotaStore } from '$lib/stores/quota.svelte';
	import { toast } from '$lib/stores/toast.svelte';
	import { dialog } from '$lib/stores/dialog.svelte';
	import { formatBytes, formatDate } from '$lib/utils';
	import { renderMarkdownToHtml } from '$lib/markdown';
	import ShareModal from '$lib/components/explorer/ShareModal.svelte';
	import MarkdownLiveEditor from '$lib/components/notes/MarkdownLiveEditor.svelte';
	import {
		FileText,
		Plus,
		Search,
		Star,
		Share2,
		Trash2,
		Save,
		Pencil,
		Bold,
		Italic,
		Strikethrough,
		Code,
		SquareCode,
		List,
		CheckSquare,
		Quote,
		Heading1,
		Heading2,
		Heading3,
		Link2,
		Minus,
		Layers,
		Lock,
		Users,
		Check,
		Download,
		X,
		Sparkles,
		Eye,
		FileCode2,
		ArrowLeft,
		Loader2
	} from 'lucide-svelte';

	let activeWs = $derived(workspaceStore.active);
	let activeWsId = $derived(activeWs?.id ?? null);

	let myNotes = $state<NoteRecord[]>([]);
	let sharedNotes = $state<NoteRecord[]>([]);
	let loadingList = $state(true);
	let loadingNote = $state(false);
	let searchQuery = $state('');
	let activeSection = $state<'mine' | 'shared'>('mine');

	let selectedNote = $state<NoteRecord | null>(null);
	let editorTitle = $state('');
	let editorContent = $state('');
	let editorMode = $state<'live' | 'source' | 'reading'>('live');
	let isDirty = $state(false);
	let saving = $state(false);
	let lastSavedAt = $state<string | null>(null);
	let editorRef = $state<ReturnType<typeof MarkdownLiveEditor> | null>(null);

	// Modals
	let shareTargetNode = $state<StorageNode | null>(null);
	let showCreateNoteModal = $state(false);
	let newNoteName = $state('');
	let creatingNote = $state(false);

	let renameTargetNote = $state<NoteRecord | null>(null);
	let renameNoteValue = $state('');
	let renamingNote = $state(false);

	let autoSaveTimer: ReturnType<typeof setTimeout> | null = null;
	let noteLoadSeq = 0;

	let canEditCurrent = $derived(
		Boolean(
			selectedNote &&
				(selectedNote.permission === 'owner' || selectedNote.permission === 'editor')
		)
	);

	let visibleList = $derived.by(() => {
		const list = activeSection === 'mine' ? myNotes : sharedNotes;
		const q = searchQuery.trim().toLowerCase();
		if (!q) return list;
		return list.filter((n) => n.title.toLowerCase().includes(q));
	});

	let wordCount = $derived.by(() => {
		const trimmed = editorContent.trim();
		if (!trimmed) return 0;
		return trimmed.split(/\s+/).length;
	});

	let contentByteLength = $derived(new TextEncoder().encode(editorContent || '').byteLength);
	let renderedReadingHtml = $derived(
		editorMode === 'reading' ? renderMarkdownToHtml(editorContent || '') : ''
	);

	async function loadNotesList(keepSelectionId?: string) {
		if (!activeWsId) {
			myNotes = [];
			sharedNotes = [];
			selectedNote = null;
			loadingList = false;
			return;
		}
		loadingList = true;
		try {
			const res = await fetch(`/api/notes?workspaceId=${encodeURIComponent(activeWsId)}`);
			const payload = await res.json();
			if (!res.ok) {
				toast.error(payload.error || 'Erro ao carregar anotações.');
				return;
			}
			myNotes = payload.myNotes || [];
			sharedNotes = payload.sharedNotes || [];

			const targetId = keepSelectionId || selectedNote?.id;
			const all = [...myNotes, ...sharedNotes];
			if (targetId && all.some((n) => n.id === targetId)) {
				const found = all.find((n) => n.id === targetId)!;
				if (!selectedNote || selectedNote.id !== found.id) {
					await openNote(found);
				}
			} else if (myNotes.length > 0 && typeof window !== 'undefined' && window.innerWidth >= 768) {
				await openNote(myNotes[0]);
			} else if (!targetId) {
				selectedNote = null;
			}
		} catch {
			toast.error('Erro de conexão ao carregar anotações.');
		} finally {
			loadingList = false;
		}
	}

	async function openNote(note: NoteRecord) {
		if (isDirty && selectedNote && canEditCurrent) {
			await saveCurrentNote(true);
		}
		if (autoSaveTimer) {
			clearTimeout(autoSaveTimer);
			autoSaveTimer = null;
		}

		const seq = ++noteLoadSeq;
		loadingNote = true;
		try {
			const res = await fetch(`/api/notes/${encodeURIComponent(note.id)}`);
			const payload = await res.json();
			if (seq !== noteLoadSeq) return;
			if (!res.ok) {
				toast.error(payload.error || 'Erro ao abrir anotação.');
				return;
			}
			selectedNote = payload.note;
			editorTitle = payload.note.title || '';
			editorContent = payload.note.content || '';
			lastSavedAt = payload.note.updated_at || null;
			isDirty = false;
		} catch {
			if (seq === noteLoadSeq) toast.error('Erro de conexão ao abrir anotação.');
		} finally {
			if (seq === noteLoadSeq) loadingNote = false;
		}
	}

	$effect(() => {
		void activeWsId;
		selectedNote = null;
		editorTitle = '';
		editorContent = '';
		isDirty = false;
		void loadNotesList();
	});

	function scheduleAutoSave() {
		if (!selectedNote || !canEditCurrent) return;
		isDirty = true;
		if (autoSaveTimer) clearTimeout(autoSaveTimer);
		autoSaveTimer = setTimeout(() => {
			void saveCurrentNote(true);
		}, 850);
	}

	function handleEditorChange(next: string) {
		editorContent = next;
		scheduleAutoSave();
	}

	async function saveCurrentNote(silent = false) {
		if (!selectedNote || !canEditCurrent || saving) return;
		if (autoSaveTimer) {
			clearTimeout(autoSaveTimer);
			autoSaveTimer = null;
		}
		saving = true;
		const noteId = selectedNote.id;
		try {
			const res = await fetch(`/api/notes/${noteId}`, {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					title: editorTitle.trim() || 'Sem título',
					content: editorContent
				})
			});
			const payload = await res.json();
			if (!res.ok) {
				if (!silent) toast.error(payload.error || 'Erro ao salvar anotação.');
				return;
			}

			isDirty = false;
			lastSavedAt = payload.updated_at || new Date().toISOString();
			if (selectedNote && selectedNote.id === noteId) {
				selectedNote = {
					...selectedNote,
					title: payload.title,
					name: payload.name,
					size_bytes: payload.size_bytes,
					updated_at: lastSavedAt || selectedNote.updated_at
				};
				editorTitle = payload.title;
			}

			myNotes = myNotes.map((n) =>
				n.id === noteId
					? {
							...n,
							title: payload.title,
							name: payload.name,
							size_bytes: payload.size_bytes,
							updated_at: lastSavedAt || n.updated_at
						}
					: n
			);
			sharedNotes = sharedNotes.map((n) =>
				n.id === noteId
					? {
							...n,
							title: payload.title,
							name: payload.name,
							size_bytes: payload.size_bytes,
							updated_at: lastSavedAt || n.updated_at
						}
					: n
			);

			if (typeof payload.used_bytes === 'number' && activeWs) {
				quotaStore.sync(payload.used_bytes, activeWs.quota_bytes, activeWs.name);
				workspaceStore.updateActiveUsage(payload.used_bytes, activeWs.quota_bytes);
			}
			if (!silent) toast.success('Anotação salva!');
		} catch {
			if (!silent) toast.error('Erro de conexão ao salvar anotação.');
		} finally {
			saving = false;
		}
	}

	async function createNote(e: SubmitEvent) {
		e.preventDefault();
		if (!activeWsId || !newNoteName.trim() || creatingNote) return;
		creatingNote = true;
		try {
			const title = newNoteName.trim();
			const starter = `# ${title}\n\nComece a escrever suas ideias em **Markdown**...\n\n- [ ] Primeira tarefa\n`;
			const res = await fetch('/api/notes', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					workspaceId: activeWsId,
					title,
					content: starter
				})
			});
			const payload = await res.json();
			if (!res.ok) {
				toast.error(payload.error || 'Erro ao criar anotação.');
				return;
			}
			showCreateNoteModal = false;
			newNoteName = '';
			activeSection = 'mine';
			toast.success(`Anotação "${payload.note.title}" criada!`);
			await loadNotesList(payload.note.id);
			await openNote(payload.note);
		} finally {
			creatingNote = false;
		}
	}

	async function submitRename(e: SubmitEvent) {
		e.preventDefault();
		if (!renameTargetNote || !renameNoteValue.trim() || renamingNote) return;
		renamingNote = true;
		try {
			const res = await fetch(`/api/notes/${renameTargetNote.id}`, {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ title: renameNoteValue.trim() })
			});
			const payload = await res.json();
			if (!res.ok) {
				toast.error(payload.error || 'Erro ao renomear anotação.');
				return;
			}
			const id = renameTargetNote.id;
			if (selectedNote?.id === id) {
				selectedNote = { ...selectedNote, title: payload.title, name: payload.name };
				editorTitle = payload.title;
			}
			myNotes = myNotes.map((n) =>
				n.id === id ? { ...n, title: payload.title, name: payload.name } : n
			);
			renameTargetNote = null;
			toast.success('Anotação renomeada!');
		} finally {
			renamingNote = false;
		}
	}

	async function toggleStar() {
		if (!selectedNote || !canEditCurrent) return;
		const next = !selectedNote.is_starred;
		const res = await fetch(`/api/notes/${selectedNote.id}`, {
			method: 'PATCH',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ is_starred: next })
		});
		if (res.ok) {
			selectedNote = { ...selectedNote, is_starred: next };
			myNotes = myNotes.map((n) => (n.id === selectedNote!.id ? { ...n, is_starred: next } : n));
		}
	}

	async function deleteNote() {
		if (!selectedNote || selectedNote.permission !== 'owner') return;
		const target = selectedNote;
		const ok = await dialog.confirm({
			title: 'Excluir anotação',
			message: `Excluir permanentemente "${target.title}"? Esta ação não pode ser desfeita.`,
			confirmText: 'Excluir',
			variant: 'danger'
		});
		if (!ok) return;

		const res = await fetch(`/api/notes/${target.id}`, { method: 'DELETE' });
		const payload = await res.json().catch(() => ({}));
		if (!res.ok) {
			toast.error(payload.error || 'Erro ao excluir anotação.');
			return;
		}
		toast.info(`"${target.title}" excluída.`);
		selectedNote = null;
		editorTitle = '';
		editorContent = '';
		isDirty = false;
		if (typeof payload.used_bytes === 'number' && activeWs) {
			quotaStore.sync(payload.used_bytes, activeWs.quota_bytes, activeWs.name);
			workspaceStore.updateActiveUsage(payload.used_bytes, activeWs.quota_bytes);
		}
		await loadNotesList();
	}

	function downloadMarkdown() {
		if (!selectedNote) return;
		const blob = new Blob([editorContent], { type: 'text/markdown;charset=utf-8' });
		const url = URL.createObjectURL(blob);
		const a = document.createElement('a');
		a.href = url;
		a.download = selectedNote.name || `${editorTitle || 'nota'}.md`;
		a.click();
		URL.revokeObjectURL(url);
	}

	function openShareModal() {
		if (!selectedNote) return;
		shareTargetNode = {
			id: selectedNote.id,
			workspace_id: selectedNote.workspace_id,
			created_by: selectedNote.created_by,
			parent_id: null,
			type: 'file',
			name: selectedNote.name,
			mime_type: 'text/markdown',
			size_bytes: selectedNote.size_bytes,
			sha256: null,
			is_starred: selectedNote.is_starred,
			is_trashed: false,
			trashed_at: null,
			created_at: selectedNote.created_at,
			updated_at: selectedNote.updated_at,
			permission: selectedNote.permission
		};
	}
</script>

<svelte:head>
	<title>{selectedNote ? `${selectedNote.title} — Anotações` : 'Anotações'} — Lizzart Explorer</title>
</svelte:head>

<div class="flex h-full min-h-0 min-w-0 flex-1 overflow-hidden">
	{#if !activeWs}
		<div class="flex flex-1 flex-col items-center justify-center p-6 text-center">
			<div class="w-full max-w-md rounded-2xl border border-[#1f2d45] bg-[#131c2e] p-8 shadow-2xl">
				<div class="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-accent-500/15 text-accent-400">
					<Layers class="h-7 w-7" />
				</div>
				<h1 class="text-lg font-bold text-white">Nenhuma Workspace Conectada</h1>
				<p class="mt-2 text-xs text-slate-400 sm:text-sm">
					Conecte-se a uma workspace para criar suas anotações pessoais em Markdown.
				</p>
			</div>
		</div>
	{:else}
		<!-- ==================== LEFT VAULT SIDEBAR ==================== -->
		<aside
			class="flex h-full w-full shrink-0 flex-col border-r border-[#1a253a] bg-[#0e1525] md:w-72 lg:w-80 {selectedNote
				? 'hidden md:flex'
				: 'flex'}"
		>
			<div class="border-b border-[#1a253a] p-3.5">
				<div class="mb-3 flex items-center justify-between gap-2">
					<div class="min-w-0">
						<div class="flex items-center gap-1.5">
							<FileText class="h-4 w-4 text-accent-400" />
							<h1 class="text-xs font-bold uppercase tracking-wider text-white">Anotações</h1>
						</div>
						<p class="truncate text-[11px] text-slate-400">Vault: {activeWs.name}</p>
					</div>
					<button
						type="button"
						onclick={() => {
							newNoteName = '';
							showCreateNoteModal = true;
						}}
						class="inline-flex shrink-0 items-center gap-1 rounded-xl bg-accent-600 px-3 py-1.5 text-xs font-semibold text-white shadow hover:bg-accent-500"
					>
						<Plus class="h-3.5 w-3.5" />
						Nova
					</button>
				</div>

				<div class="relative mb-2.5">
					<Search class="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
					<input
						type="text"
						bind:value={searchQuery}
						placeholder="Buscar anotações..."
						class="w-full rounded-xl border border-[#1f2d45] bg-[#0b101b] py-2 pr-3 pl-8 text-xs text-white placeholder-slate-500 outline-none focus:border-accent-500"
					/>
				</div>

				<div class="grid grid-cols-2 gap-1 rounded-xl border border-[#1f2d45] bg-[#0b101b] p-1 text-[11px] font-medium">
					<button
						type="button"
						onclick={() => (activeSection = 'mine')}
						class="inline-flex items-center justify-center gap-1.5 rounded-lg py-1.5 transition {activeSection === 'mine'
							? 'bg-[#19253c] text-white'
							: 'text-slate-400 hover:text-slate-200'}"
					>
						<Lock class="h-3 w-3 text-accent-400" />
						Minhas ({myNotes.length})
					</button>
					<button
						type="button"
						onclick={() => (activeSection = 'shared')}
						class="inline-flex items-center justify-center gap-1.5 rounded-lg py-1.5 transition {activeSection === 'shared'
							? 'bg-[#19253c] text-white'
							: 'text-slate-400 hover:text-slate-200'}"
					>
						<Users class="h-3 w-3 text-sky-400" />
						Compart. ({sharedNotes.length})
					</button>
				</div>
			</div>

			<div class="min-h-0 flex-1 overflow-y-auto p-2.5">
				{#if loadingList}
					<div class="flex items-center justify-center py-12 text-xs text-slate-400">
						<Loader2 class="mr-2 h-4 w-4 animate-spin text-accent-400" />
						Carregando...
					</div>
				{:else if visibleList.length === 0}
					<div class="rounded-xl border border-dashed border-[#233047] px-4 py-10 text-center text-xs text-slate-400">
						{searchQuery
							? `Nenhuma nota para "${searchQuery}".`
							: activeSection === 'mine'
								? 'Crie sua primeira anotação privada clicando em "+ Nova".'
								: 'Nenhuma anotação compartilhada com você.'}
					</div>
				{:else}
					<div class="space-y-1.5">
						{#each visibleList as note (note.id)}
							{@const isActive = selectedNote?.id === note.id}
							<!-- svelte-ignore a11y_click_events_have_key_events -->
							<div
								onclick={() => openNote(note)}
								role="button"
								tabindex="0"
								class="group rounded-xl border p-3 transition-colors {isActive
									? 'border-accent-500/50 bg-[#18253d]'
									: 'border-transparent bg-[#131c2e]/60 hover:border-[#233047] hover:bg-[#152036]'}"
							>
								<div class="flex items-start justify-between gap-2">
									<div class="flex min-w-0 items-center gap-1.5">
										{#if note.is_starred}
											<Star class="h-3.5 w-3.5 shrink-0 fill-amber-400 text-amber-400" />
										{/if}
										<p class="truncate text-xs font-semibold text-white sm:text-sm">
											{note.title}
										</p>
									</div>
									{#if note.permission === 'owner' || note.permission === 'editor'}
										<button
											type="button"
											onclick={(e) => {
												e.stopPropagation();
												renameTargetNote = note;
												renameNoteValue = note.title;
											}}
											class="shrink-0 rounded p-1 text-slate-400 opacity-0 transition hover:bg-[#22304c] hover:text-white group-hover:opacity-100"
											title="Renomear"
										>
											<Pencil class="h-3 w-3" />
										</button>
									{/if}
								</div>
								<div class="mt-1.5 flex items-center justify-between text-[10px] text-slate-400">
									<span>.md • {formatBytes(note.size_bytes)}</span>
									<span>{formatDate(note.updated_at)}</span>
								</div>
							</div>
						{/each}
					</div>
				{/if}
			</div>

			<div class="border-t border-[#1a253a] px-3.5 py-2 text-[11px] text-slate-500">
				<span class="inline-flex items-center gap-1.5">
					<Lock class="h-3 w-3 text-accent-400" />
					Visível só para você • Oculto de Arquivos
				</span>
			</div>
		</aside>

		<!-- ==================== MAIN EDITOR CANVAS ==================== -->
		<section class="flex min-h-0 min-w-0 flex-1 flex-col bg-[#0b101b]">
			{#if !selectedNote}
				<div class="flex flex-1 flex-col items-center justify-center p-6 text-center">
					<div class="mb-4 flex h-16 w-16 items-center justify-center rounded-2xl border border-[#1f2d45] bg-[#131c2e] text-accent-400">
						<Sparkles class="h-8 w-8" />
					</div>
					<h2 class="text-lg font-bold text-white">Editor Markdown com Live Preview</h2>
					<p class="mt-1.5 max-w-md text-xs leading-relaxed text-slate-400 sm:text-sm">
						Selecione uma anotação à esquerda ou crie uma nova. Suporte completo a seleção multilinha, desfazer/refazer, atalhos de teclado e checklists interativas.
					</p>
					<button
						type="button"
						onclick={() => {
							newNoteName = '';
							showCreateNoteModal = true;
						}}
						class="mt-5 inline-flex items-center gap-2 rounded-xl bg-accent-600 px-4 py-2.5 text-xs font-semibold text-white shadow hover:bg-accent-500"
					>
						<Plus class="h-4 w-4" />
						Nova Anotação
					</button>
				</div>
			{:else}
				<!-- Top Header Bar -->
				<div class="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[#1a253a] bg-[#0e1525] px-3 py-2.5 sm:px-5">
					<div class="flex min-w-0 flex-1 items-center gap-2">
						<button
							type="button"
							onclick={() => (selectedNote = null)}
							class="rounded-lg p-1.5 text-slate-400 hover:bg-[#19253c] hover:text-white md:hidden"
							aria-label="Voltar à lista"
						>
							<ArrowLeft class="h-4 w-4" />
						</button>
						<input
							type="text"
							bind:value={editorTitle}
							disabled={!canEditCurrent}
							oninput={scheduleAutoSave}
							placeholder="Título da anotação..."
							class="min-w-0 flex-1 bg-transparent text-sm font-bold text-white outline-none placeholder:text-slate-500 sm:text-base"
						/>
					</div>

					<div class="flex flex-wrap items-center gap-1.5">
						<!-- Mode Switcher: Live Preview / Source / Reading -->
						<div class="flex items-center rounded-xl border border-[#233047] bg-[#0b101b] p-0.5 text-[11px] font-medium">
							<button
								type="button"
								onclick={() => (editorMode = 'live')}
								class="inline-flex items-center gap-1 rounded-lg px-2 py-1 transition {editorMode === 'live'
									? 'bg-accent-600 text-white'
									: 'text-slate-400 hover:text-white'}"
								title="Live Preview (estilo Obsidian)"
							>
								<Sparkles class="h-3 w-3" />
								<span class="hidden sm:inline">Live Preview</span>
							</button>
							<button
								type="button"
								onclick={() => (editorMode = 'source')}
								class="inline-flex items-center gap-1 rounded-lg px-2 py-1 transition {editorMode === 'source'
									? 'bg-accent-600 text-white'
									: 'text-slate-400 hover:text-white'}"
								title="Código Markdown puro"
							>
								<FileCode2 class="h-3 w-3" />
								<span class="hidden sm:inline">Fonte</span>
							</button>
							<button
								type="button"
								onclick={() => (editorMode = 'reading')}
								class="inline-flex items-center gap-1 rounded-lg px-2 py-1 transition {editorMode === 'reading'
									? 'bg-accent-600 text-white'
									: 'text-slate-400 hover:text-white'}"
								title="Modo Leitura"
							>
								<Eye class="h-3 w-3" />
								<span class="hidden sm:inline">Leitura</span>
							</button>
						</div>

						{#if canEditCurrent}
							<button
								type="button"
								onclick={toggleStar}
								class="rounded-xl border border-[#233047] bg-[#131c2e] p-2 text-slate-300 hover:bg-[#19253c]"
								title={selectedNote.is_starred ? 'Remover destaque' : 'Destacar anotação'}
							>
								<Star
									class="h-4 w-4 {selectedNote.is_starred
										? 'fill-amber-400 text-amber-400'
										: 'text-slate-400'}"
								/>
							</button>
						{/if}

						{#if selectedNote.permission === 'owner'}
							<button
								type="button"
								onclick={openShareModal}
								class="inline-flex items-center gap-1.5 rounded-xl border border-[#233047] bg-[#131c2e] px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-[#19253c]"
							>
								<Share2 class="h-3.5 w-3.5 text-accent-400" />
								<span class="hidden sm:inline">Compartilhar</span>
							</button>
						{/if}

						<button
							type="button"
							onclick={downloadMarkdown}
							class="rounded-xl border border-[#233047] bg-[#131c2e] p-2 text-slate-300 hover:bg-[#19253c] hover:text-white"
							title="Baixar .md"
						>
							<Download class="h-4 w-4" />
						</button>

						{#if canEditCurrent}
							<button
								type="button"
								disabled={saving}
								onclick={() => saveCurrentNote(false)}
								class="inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition {isDirty
									? 'bg-accent-600 text-white hover:bg-accent-500'
									: 'border border-emerald-500/30 bg-emerald-500/15 text-emerald-300'}"
							>
								{#if saving}
									<Loader2 class="h-3.5 w-3.5 animate-spin" />
									Salvando...
								{:else if isDirty}
									<Save class="h-3.5 w-3.5" />
									Salvar
								{:else}
									<Check class="h-3.5 w-3.5" />
									Salvo
								{/if}
							</button>
						{/if}

						{#if selectedNote.permission === 'owner'}
							<button
								type="button"
								onclick={deleteNote}
								class="rounded-xl border border-rose-500/30 bg-rose-500/10 p-2 text-rose-300 hover:bg-rose-500/20"
								title="Excluir anotação"
							>
								<Trash2 class="h-4 w-4" />
							</button>
						{/if}
					</div>
				</div>

				<!-- Formatting Toolbar & Live Stats -->
				<div class="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[#1a253a] bg-[#0c1220] px-3 py-1.5 sm:px-5">
					{#if canEditCurrent && editorMode !== 'reading'}
						<div class="flex flex-wrap items-center gap-0.5 text-slate-400">
							<button type="button" onclick={() => editorRef?.toggleLinePrefix('# ')} class="rounded-lg p-1.5 hover:bg-[#19253c] hover:text-white" title="Título 1"><Heading1 class="h-3.5 w-3.5" /></button>
							<button type="button" onclick={() => editorRef?.toggleLinePrefix('## ')} class="rounded-lg p-1.5 hover:bg-[#19253c] hover:text-white" title="Título 2"><Heading2 class="h-3.5 w-3.5" /></button>
							<button type="button" onclick={() => editorRef?.toggleLinePrefix('### ')} class="rounded-lg p-1.5 hover:bg-[#19253c] hover:text-white" title="Título 3"><Heading3 class="h-3.5 w-3.5" /></button>
							<span class="mx-1 h-4 w-px bg-[#1f2d45]"></span>
							<button type="button" onclick={() => editorRef?.toggleWrap('**', '**', 'negrito')} class="rounded-lg p-1.5 hover:bg-[#19253c] hover:text-white" title="Negrito (Ctrl+B)"><Bold class="h-3.5 w-3.5" /></button>
							<button type="button" onclick={() => editorRef?.toggleWrap('*', '*', 'itálico')} class="rounded-lg p-1.5 hover:bg-[#19253c] hover:text-white" title="Itálico (Ctrl+I)"><Italic class="h-3.5 w-3.5" /></button>
							<button type="button" onclick={() => editorRef?.toggleWrap('~~', '~~', 'tachado')} class="rounded-lg p-1.5 hover:bg-[#19253c] hover:text-white" title="Tachado"><Strikethrough class="h-3.5 w-3.5" /></button>
							<button type="button" onclick={() => editorRef?.toggleWrap('`', '`', 'código')} class="rounded-lg p-1.5 hover:bg-[#19253c] hover:text-white" title="Código inline (Ctrl+E)"><Code class="h-3.5 w-3.5" /></button>
							<span class="mx-1 h-4 w-px bg-[#1f2d45]"></span>
							<button type="button" onclick={() => editorRef?.toggleLinePrefix('- ')} class="rounded-lg p-1.5 hover:bg-[#19253c] hover:text-white" title="Lista"><List class="h-3.5 w-3.5" /></button>
							<button type="button" onclick={() => editorRef?.toggleLinePrefix('- [ ] ')} class="rounded-lg p-1.5 hover:bg-[#19253c] hover:text-white" title="Checklist"><CheckSquare class="h-3.5 w-3.5" /></button>
							<button type="button" onclick={() => editorRef?.toggleLinePrefix('> ')} class="rounded-lg p-1.5 hover:bg-[#19253c] hover:text-white" title="Citação"><Quote class="h-3.5 w-3.5" /></button>
							<button type="button" onclick={() => editorRef?.insertSnippet('\n```\n\n```\n')} class="rounded-lg p-1.5 hover:bg-[#19253c] hover:text-white" title="Bloco de código"><SquareCode class="h-3.5 w-3.5" /></button>
							<button type="button" onclick={() => editorRef?.toggleWrap('[', '](https://)', 'link')} class="rounded-lg p-1.5 hover:bg-[#19253c] hover:text-white" title="Link (Ctrl+K)"><Link2 class="h-3.5 w-3.5" /></button>
							<button type="button" onclick={() => editorRef?.insertSnippet('\n---\n')} class="rounded-lg p-1.5 hover:bg-[#19253c] hover:text-white" title="Linha divisória"><Minus class="h-3.5 w-3.5" /></button>
						</div>
					{:else}
						<span class="text-[11px] text-slate-400">
							{editorMode === 'reading' ? 'Modo de leitura renderizado' : 'Somente leitura'}
						</span>
					{/if}

					<div class="ml-auto flex items-center gap-2 font-mono text-[11px] text-slate-500">
						<span>{wordCount} {wordCount === 1 ? 'palavra' : 'palavras'}</span>
						<span>•</span>
						<span>{formatBytes(contentByteLength)}</span>
						{#if lastSavedAt}
							<span class="hidden sm:inline">• {formatDate(lastSavedAt)}</span>
						{/if}
					</div>
				</div>

				<!-- Editor Surface -->
				<div class="min-h-0 flex-1 overflow-hidden">
					{#if loadingNote}
						<div class="flex h-full items-center justify-center text-xs text-slate-400">
							<Loader2 class="mr-2 h-4 w-4 animate-spin text-accent-400" />
							Carregando anotação...
						</div>
					{:else if editorMode === 'reading'}
						<div class="h-full overflow-y-auto px-6 py-8">
							<article class="lizzart-md-reading mx-auto max-w-[820px] select-text">
								{@html renderedReadingHtml}
							</article>
						</div>
					{:else}
						{#key selectedNote.id}
							<MarkdownLiveEditor
								bind:this={editorRef}
								value={editorContent}
								readonly={!canEditCurrent}
								livePreview={editorMode === 'live'}
								onChange={handleEditorChange}
								onSave={() => saveCurrentNote(false)}
							/>
						{/key}
					{/if}
				</div>
			{/if}
		</section>
	{/if}
</div>

<!-- Create Note Modal -->
{#if showCreateNoteModal}
	<div class="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
		<form
			onsubmit={createNote}
			class="w-full max-w-sm rounded-2xl border border-[#233047] bg-[#131c2e] p-5 shadow-2xl"
		>
			<div class="mb-3 flex items-center justify-between">
				<h3 class="text-base font-semibold text-white">Nova Anotação</h3>
				<button
					type="button"
					onclick={() => (showCreateNoteModal = false)}
					class="rounded-lg p-1 text-slate-400 hover:bg-[#1b273d] hover:text-white"
				>
					<X class="h-4 w-4" />
				</button>
			</div>
			<input
				type="text"
				required
				maxlength="180"
				bind:value={newNoteName}
				placeholder="Título da anotação..."
				class="w-full rounded-xl border border-[#233047] bg-[#0b101b] px-3.5 py-2.5 text-sm text-white outline-none focus:border-accent-500"
			/>
			<div class="mt-4 flex justify-end gap-2">
				<button
					type="button"
					onclick={() => (showCreateNoteModal = false)}
					class="rounded-xl border border-[#233047] px-4 py-2 text-xs font-medium text-slate-300 hover:bg-[#19253b]"
				>
					Cancelar
				</button>
				<button
					type="submit"
					disabled={creatingNote}
					class="rounded-xl bg-accent-600 px-4 py-2 text-xs font-semibold text-white hover:bg-accent-500 disabled:opacity-50"
				>
					{creatingNote ? 'Criando...' : 'Criar'}
				</button>
			</div>
		</form>
	</div>
{/if}

<!-- Rename Note Modal -->
{#if renameTargetNote}
	<div class="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
		<form
			onsubmit={submitRename}
			class="w-full max-w-sm rounded-2xl border border-[#233047] bg-[#131c2e] p-5 shadow-2xl"
		>
			<h3 class="mb-3 text-base font-semibold text-white">Renomear Anotação</h3>
			<input
				type="text"
				required
				maxlength="180"
				bind:value={renameNoteValue}
				class="w-full rounded-xl border border-[#233047] bg-[#0b101b] px-3.5 py-2.5 text-sm text-white outline-none focus:border-accent-500"
			/>
			<div class="mt-4 flex justify-end gap-2">
				<button
					type="button"
					onclick={() => (renameTargetNote = null)}
					class="rounded-xl border border-[#233047] px-4 py-2 text-xs font-medium text-slate-300 hover:bg-[#19253b]"
				>
					Cancelar
				</button>
				<button
					type="submit"
					disabled={renamingNote}
					class="rounded-xl bg-accent-600 px-4 py-2 text-xs font-semibold text-white hover:bg-accent-500 disabled:opacity-50"
				>
					{renamingNote ? 'Salvando...' : 'Salvar'}
				</button>
			</div>
		</form>
	</div>
{/if}

{#if shareTargetNode}
	<ShareModal
		node={shareTargetNode}
		onClose={() => (shareTargetNode = null)}
		onUpdated={() => loadNotesList(selectedNote?.id)}
	/>
{/if}

<style>
	:global(.lizzart-md-reading h1) {
		font-size: 1.85rem;
		font-weight: 700;
		color: #ffffff;
		border-bottom: 1px solid #1f2d45;
		padding-bottom: 0.4rem;
		margin: 0.5rem 0 1rem;
	}
	:global(.lizzart-md-reading h2) {
		font-size: 1.45rem;
		font-weight: 700;
		color: #ffffff;
		margin: 1.25rem 0 0.6rem;
	}
	:global(.lizzart-md-reading h3) {
		font-size: 1.15rem;
		font-weight: 600;
		color: #f8fafc;
		margin: 1rem 0 0.5rem;
	}
	:global(.lizzart-md-reading p) {
		color: #e2e8f0;
		line-height: 1.75;
		margin: 0.6rem 0;
	}
	:global(.lizzart-md-reading ul),
	:global(.lizzart-md-reading ol) {
		padding-left: 1.4rem;
		margin: 0.6rem 0;
		color: #e2e8f0;
	}
	:global(.lizzart-md-reading li) {
		margin: 0.3rem 0;
	}
	:global(.lizzart-md-reading blockquote) {
		border-left: 3px solid var(--accent-500);
		background: rgba(19, 28, 46, 0.55);
		padding: 0.5rem 1rem;
		margin: 0.8rem 0;
		border-radius: 0 0.5rem 0.5rem 0;
		color: #cbd5e1;
		font-style: italic;
	}
	:global(.lizzart-md-reading code) {
		font-family: var(--font-mono);
		font-size: 0.88em;
		background: #131c2e;
		border: 1px solid #233047;
		color: var(--accent-300);
		padding: 0.1rem 0.35rem;
		border-radius: 0.35rem;
	}
	:global(.lizzart-md-reading pre) {
		background: #0e1525;
		border: 1px solid #1f2d45;
		padding: 0.9rem 1rem;
		border-radius: 0.75rem;
		overflow-x: auto;
		margin: 0.9rem 0;
	}
	:global(.lizzart-md-reading pre code) {
		border: none;
		background: transparent;
		padding: 0;
		color: #e2e8f0;
	}
	:global(.lizzart-md-reading a) {
		color: var(--accent-400);
		text-decoration: underline;
		text-underline-offset: 3px;
	}
	:global(.lizzart-md-reading hr) {
		border: none;
		border-top: 1px solid #233047;
		margin: 1.25rem 0;
	}
</style>
