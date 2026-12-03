<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { page } from '$app/stores';
	import { goto, invalidateAll } from '$app/navigation';
	import { quotaStore } from '$lib/stores/quota.svelte';
	import { workspaceStore } from '$lib/stores/workspace.svelte';
	import { themeStore } from '$lib/stores/theme.svelte';
	import { i18n } from '$lib/stores/i18n.svelte';
	import { dragStore, LIZZART_DRAG_MIME } from '$lib/stores/drag.svelte';
	import { transferManager } from '$lib/stores/transfers.svelte';
	import { toast } from '$lib/stores/toast.svelte';
	import { formatBytes, getInitials } from '$lib/utils';
	import {
		HardDrive,
		Clock,
		Star,
		Users,
		Trash2,
		Shield,
		Server,
		LogOut,
		Menu,
		X,
		Settings,
		Database,
		Layers,
		ChevronDown,
		Check,
		Plus,
		Puzzle,
		FileText,
		Image,
		Film,
		Music,
		PanelRightClose,
		PanelRightOpen
	} from 'lucide-svelte';

	let { data, children } = $props();
	let mobileOpen = $state(false);
	let rightOpen = $state(
		(() => {
			if (typeof window === 'undefined') return true;
			try {
				const saved = localStorage.getItem('lizzart_right_sidebar_open');
				if (saved === '0' || saved === '1') return saved === '1';
				return window.innerWidth >= 1024;
			} catch {
				return true;
			}
		})()
	);
	let wsDropdownOpen = $state(false);
	let sidebarDropTarget = $state<'root' | 'starred' | 'trash' | null>(null);

	onMount(() => {
		transferManager.restorePendingTransfers(() => {
			dragStore.notifyChanged();
		});
	});

	let rightSidebarUserToggled = false;
	let lastSyncedUserId: string | null = null;

	function persistProfilePref(patch: Record<string, unknown>) {
		if (typeof fetch === 'undefined') return;
		fetch('/api/auth/profile', {
			method: 'PATCH',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(patch)
		}).catch(() => {});
	}

	function toggleRightSidebar(next?: boolean) {
		rightSidebarUserToggled = true;
		rightOpen = next !== undefined ? next : !rightOpen;
		try {
			if (typeof localStorage !== 'undefined') {
				localStorage.setItem('lizzart_right_sidebar_open', rightOpen ? '1' : '0');
			}
		} catch {
			// ignore storage errors
		}
		persistProfilePref({ right_sidebar_open: rightOpen });
	}

	// Hydrate theme, i18n, and active workspace synchronously for SSR and first paint
	function syncLayoutState() {
		const u = data.user;
		const wsList = data.workspaces || [];
		const urlWs = $page.url.searchParams.get('ws');
		untrack(() => {
			if (u) {
				if (lastSyncedUserId !== u.id) {
					lastSyncedUserId = u.id;
					rightSidebarUserToggled = false;
				}
				themeStore.init(u.accent_color, u.layout_density);
				i18n.init(u.language, u.country);
				if (
					!rightSidebarUserToggled &&
					u.right_sidebar_open !== null &&
					u.right_sidebar_open !== undefined
				) {
					rightOpen = u.right_sidebar_open;
				}
			}
			workspaceStore.sync(wsList, urlWs, u?.last_workspace_id ?? null, u?.id ?? null);
		});
	}

	syncLayoutState();

	$effect(() => {
		syncLayoutState();
	});

	$effect(() => {
		const activeWs = workspaceStore.active;
		if (activeWs) {
			quotaStore.sync(activeWs.used_bytes, activeWs.quota_bytes, activeWs.name);
		} else {
			quotaStore.clear();
		}
	});

	let currentPath = $derived($page.url.pathname);
	let currentView = $derived($page.url.searchParams.get('view') || 'drive');
	let activeWs = $derived(workspaceStore.active);
	let hasRightPanel = $derived(
		data.plugins?.notes !== false ||
			data.plugins?.mc_servers !== false ||
			data.user.role === 'admin'
	);

	let quotaBarPercent = $derived.by(() => {
		if (!quotaStore.hasWorkspace || quotaStore.usedBytes <= 0) return 0;
		if (quotaStore.quotaBytes < 0) {
			return Math.min(100, Math.max(3, Math.round(Math.log10(quotaStore.usedBytes / 1024 + 1) * 12)));
		}
		if (quotaStore.quotaBytes === 0) return 0;
		return Math.min(100, Math.max(1, Math.round((quotaStore.usedBytes / quotaStore.quotaBytes) * 100)));
	});

	function isNavActive(path: string, view?: string): boolean {
		if (path === '/') {
			return currentPath === '/' && currentView === (view || 'drive');
		}
		return currentPath.startsWith(path);
	}

	function roleLabel(role: string): string {
		if (role === 'manager') return i18n.t('role.manager');
		if (role === 'editor') return i18n.t('role.editor');
		return i18n.t('role.viewer');
	}

	function selectWorkspace(wsId: string) {
		workspaceStore.setActive(wsId);
		persistProfilePref({ last_workspace_id: wsId });
		wsDropdownOpen = false;
		mobileOpen = false;
		if (currentPath === '/') {
			const params = new URLSearchParams();
			params.set('ws', wsId);
			if (currentView !== 'drive' && currentView !== 'shared') {
				params.set('view', currentView);
			}
			goto(`/?${params.toString()}`);
		} else if (currentPath.startsWith('/notes')) {
			goto(`/notes?ws=${encodeURIComponent(wsId)}`);
		} else {
			goto(`/?ws=${encodeURIComponent(wsId)}`);
		}
	}

	function navHref(viewName?: string): string {
		const params = new URLSearchParams();
		if (viewName && viewName !== 'drive') params.set('view', viewName);
		if (activeWs && viewName !== 'shared') params.set('ws', activeWs.id);
		const qs = params.toString();
		return qs ? `/?${qs}` : '/';
	}

	function onNavDragOver(e: DragEvent, target: 'root' | 'starred' | 'trash') {
		if (!dragStore.active && !e.dataTransfer?.types.includes(LIZZART_DRAG_MIME)) return;
		e.preventDefault();
		if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
		sidebarDropTarget = target;
	}

	async function onNavDrop(e: DragEvent, target: 'root' | 'starred' | 'trash') {
		e.preventDefault();
		sidebarDropTarget = null;
		const items = [...dragStore.draggingNodes];
		dragStore.end();
		if (items.length === 0) return;

		if (target === 'root') {
			for (const item of items) {
				if (item.permission !== 'owner' && item.permission !== 'editor') continue;
				await fetch(`/api/files/${item.id}`, {
					method: 'PATCH',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ parent_id: null })
				});
			}
			toast.success(
				items.length === 1
					? `"${items[0].name}" movido para a raiz da workspace!`
					: `${items.length} itens movidos para a raiz da workspace!`
			);
			dragStore.notifyChanged();
		} else if (target === 'starred') {
			for (const item of items) {
				if (item.permission !== 'owner' && item.permission !== 'editor') continue;
				await fetch(`/api/files/${item.id}`, {
					method: 'PATCH',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ is_starred: true })
				});
			}
			toast.success(
				items.length === 1
					? `"${items[0].name}" adicionado aos Favoritos!`
					: `${items.length} itens adicionados aos Favoritos!`
			);
			dragStore.notifyChanged();
		} else if (target === 'trash') {
			for (const item of items) {
				if (item.permission !== 'owner' && item.permission !== 'editor') continue;
				await fetch(`/api/files/${item.id}`, { method: 'DELETE' });
			}
			toast.info(
				items.length === 1
					? `"${items[0].name}" movido para a Lixeira.`
					: `${items.length} itens movidos para a Lixeira.`
			);
			dragStore.notifyChanged();
		}
	}

	async function logout() {
		await fetch('/api/auth/logout', { method: 'POST' });
		workspaceStore.setActive(null);
		lastSyncedUserId = null;
		toast.info('Você saiu da sua conta.');
		await invalidateAll();
		await goto('/login');
	}
</script>

<svelte:window
	onclick={() => (wsDropdownOpen = false)}
	onkeydown={(e) => {
		if (e.key === 'Escape') wsDropdownOpen = false;
	}}
/>

<div class="flex h-dvh w-full overflow-hidden bg-[#0b101b] text-slate-100">
	{#if mobileOpen}
		<button
			type="button"
			onclick={() => {
				mobileOpen = false;
				wsDropdownOpen = false;
			}}
			class="fixed inset-0 z-30 bg-black/65 backdrop-blur-xs lg:hidden"
			aria-label="Fechar menu"
		></button>
	{/if}

	<!-- Sidebar -->
	<aside
		class="fixed inset-y-0 left-0 z-40 flex w-[82vw] max-w-72 shrink-0 flex-col border-r border-[#1a253a] bg-[#0e1525] transition-transform duration-200 lg:static lg:w-64 lg:translate-x-0 {mobileOpen
			? 'translate-x-0'
			: '-translate-x-full'}"
	>
		<!-- Top Header: Active Workspace Icon, Name & User Role (replaces static app brand) -->
		<div class="relative px-3 pt-3.5 pb-3">
			<div class="flex items-center gap-2">
				{#if activeWs}
					<button
						type="button"
						onclick={(e) => {
							e.stopPropagation();
							wsDropdownOpen = !wsDropdownOpen;
						}}
						aria-expanded={wsDropdownOpen}
						aria-haspopup="menu"
						class="flex min-w-0 flex-1 items-center justify-between gap-2.5 rounded-xl border border-[#1f2d45] bg-[#131c2e] px-3 py-2.5 text-left transition hover:border-accent-500/40"
					>
						<div class="flex min-w-0 items-center gap-3">
							<span
								class="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-white shadow-lg"
								style="background-color: {activeWs.color}"
							>
								<Layers class="h-5 w-5" />
							</span>
							<div class="min-w-0">
								<span class="block truncate text-sm font-bold tracking-tight text-white">
									{activeWs.name}
								</span>
								<span class="block truncate text-[11px] text-slate-400">
									Workspace • {roleLabel(activeWs.role)}
								</span>
							</div>
						</div>
						<ChevronDown class="h-4 w-4 shrink-0 text-slate-400 transition {wsDropdownOpen ? 'rotate-180' : ''}" />
					</button>
				{:else}
					<div class="flex min-w-0 flex-1 items-center justify-between gap-2.5 rounded-xl border border-dashed border-[#233047] bg-[#111929]/70 px-3 py-2.5 text-xs">
						<div class="flex min-w-0 items-center gap-3">
							<div class="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#19253c] text-slate-400">
								<Layers class="h-5 w-5" />
							</div>
							<div class="min-w-0">
								<span class="block truncate text-sm font-bold text-slate-200">
									{i18n.t('nav.no_workspace')}
								</span>
								{#if data.user.role === 'admin'}
									<a
										href="/admin"
										onclick={() => (mobileOpen = false)}
										class="inline-flex items-center gap-1 text-[11px] font-semibold text-accent-400 hover:underline"
									>
										<Plus class="h-3 w-3" /> {i18n.t('nav.create_connect_admin')}
									</a>
								{:else}
									<span class="block truncate text-[10px] text-slate-500">
										{i18n.t('nav.waiting_admin')}
									</span>
								{/if}
							</div>
						</div>
					</div>
				{/if}

				<button
					type="button"
					onclick={() => (mobileOpen = false)}
					class="shrink-0 rounded-lg p-1.5 text-slate-400 hover:bg-[#19253c] hover:text-white lg:hidden"
					aria-label="Fechar menu lateral"
				>
					<X class="h-5 w-5" />
				</button>
			</div>

			{#if activeWs && wsDropdownOpen}
				<div
					role="menu"
					tabindex="-1"
					onclick={(e) => e.stopPropagation()}
					onkeydown={(e) => e.stopPropagation()}
					class="absolute inset-x-3 top-full z-50 mt-1 max-h-60 overflow-y-auto rounded-xl border border-[#2a3b58] bg-[#111929] p-1.5 shadow-2xl"
				>
					<p class="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
						{i18n.t('nav.your_workspaces')} ({workspaceStore.workspaces.length})
					</p>
					{#each workspaceStore.workspaces as ws (ws.id)}
						<button
							type="button"
							onclick={() => selectWorkspace(ws.id)}
							class="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition {ws.id === activeWs.id
								? 'bg-accent-500/15 text-white'
								: 'text-slate-300 hover:bg-[#19253c]'}"
						>
							<span class="flex min-w-0 items-center gap-2">
								<span class="h-2.5 w-2.5 shrink-0 rounded-full" style="background-color: {ws.color}"></span>
								<span class="truncate font-medium">{ws.name}</span>
							</span>
							<span class="flex shrink-0 items-center gap-1.5">
								<span class="text-[10px] text-slate-500">{roleLabel(ws.role)}</span>
								{#if ws.id === activeWs.id}
									<Check class="h-3.5 w-3.5 text-accent-400" />
								{/if}
							</span>
						</button>
					{/each}
					{#if data.user.role === 'admin'}
						<div class="my-1 border-t border-[#1f2d45]"></div>
						<a
							href="/admin"
							onclick={() => {
								wsDropdownOpen = false;
								mobileOpen = false;
							}}
							class="flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium text-accent-300 hover:bg-accent-500/15"
						>
							<Plus class="h-3.5 w-3.5" />
							{i18n.t('nav.manage_workspaces')}
						</a>
					{/if}
				</div>
			{/if}
		</div>

		<!-- Navigation (Explorer Only) -->
		<nav class="flex-1 overflow-y-auto px-3 py-1">
			<div class="space-y-1">
				<a
					href={navHref('drive')}
					onclick={() => (mobileOpen = false)}
					ondragover={(e) => onNavDragOver(e, 'root')}
					ondragleave={() => {
						if (sidebarDropTarget === 'root') sidebarDropTarget = null;
					}}
					ondrop={(e) => onNavDrop(e, 'root')}
					class="flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition {sidebarDropTarget === 'root'
						? 'bg-accent-500/25 text-white ring-2 ring-accent-400'
						: isNavActive('/', 'drive')
							? 'bg-[#19253c] text-white shadow-xs ring-1 ring-accent-500/40'
							: 'text-slate-400 hover:bg-[#141e33] hover:text-slate-200'}"
				>
					<HardDrive class="h-4 w-4 shrink-0 {isNavActive('/', 'drive') || sidebarDropTarget === 'root' ? 'text-accent-400' : ''}" />
					<span class="truncate">{i18n.t('nav.files')}</span>
				</a>
				<a
					href={navHref('photos')}
					onclick={() => (mobileOpen = false)}
					class="flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition {isNavActive('/', 'photos')
						? 'bg-[#19253c] text-white shadow-xs ring-1 ring-accent-500/40'
						: 'text-slate-400 hover:bg-[#141e33] hover:text-slate-200'}"
				>
					<Image class="h-4 w-4 shrink-0 {isNavActive('/', 'photos') ? 'text-accent-400' : ''}" />
					<span class="truncate">{i18n.t('nav.photos')}</span>
				</a>
				<a
					href={navHref('videos')}
					onclick={() => (mobileOpen = false)}
					class="flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition {isNavActive('/', 'videos')
						? 'bg-[#19253c] text-white shadow-xs ring-1 ring-accent-500/40'
						: 'text-slate-400 hover:bg-[#141e33] hover:text-slate-200'}"
				>
					<Film class="h-4 w-4 shrink-0 {isNavActive('/', 'videos') ? 'text-accent-400' : ''}" />
					<span class="truncate">{i18n.t('nav.videos')}</span>
				</a>
				<a
					href={navHref('audio')}
					onclick={() => (mobileOpen = false)}
					class="flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition {isNavActive('/', 'audio')
						? 'bg-[#19253c] text-white shadow-xs ring-1 ring-accent-500/40'
						: 'text-slate-400 hover:bg-[#141e33] hover:text-slate-200'}"
				>
					<Music class="h-4 w-4 shrink-0 {isNavActive('/', 'audio') ? 'text-accent-400' : ''}" />
					<span class="truncate">{i18n.t('nav.audio')}</span>
				</a>
			</div>

			<div class="my-3 border-t border-[#1a253a]"></div>

			<div class="space-y-1">
				<a
					href={navHref('recent')}
					onclick={() => (mobileOpen = false)}
					class="flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition {isNavActive('/', 'recent')
						? 'bg-[#19253c] text-white shadow-xs ring-1 ring-accent-500/40'
						: 'text-slate-400 hover:bg-[#141e33] hover:text-slate-200'}"
				>
					<Clock class="h-4 w-4 shrink-0 {isNavActive('/', 'recent') ? 'text-accent-400' : ''}" />
					<span class="truncate">{i18n.t('nav.recent')}</span>
				</a>
				<a
					href={navHref('starred')}
					onclick={() => (mobileOpen = false)}
					ondragover={(e) => onNavDragOver(e, 'starred')}
					ondragleave={() => {
						if (sidebarDropTarget === 'starred') sidebarDropTarget = null;
					}}
					ondrop={(e) => onNavDrop(e, 'starred')}
					class="flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition {sidebarDropTarget === 'starred'
						? 'bg-amber-500/20 text-white ring-2 ring-amber-400'
						: isNavActive('/', 'starred')
							? 'bg-[#19253c] text-white shadow-xs ring-1 ring-accent-500/40'
							: 'text-slate-400 hover:bg-[#141e33] hover:text-slate-200'}"
				>
					<Star class="h-4 w-4 shrink-0 {isNavActive('/', 'starred') || sidebarDropTarget === 'starred' ? 'text-amber-400' : ''}" />
					<span class="truncate">{i18n.t('nav.starred')}</span>
				</a>
				<a
					href={navHref('shared')}
					onclick={() => (mobileOpen = false)}
					class="flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition {isNavActive('/', 'shared')
						? 'bg-[#19253c] text-white shadow-xs ring-1 ring-accent-500/40'
						: 'text-slate-400 hover:bg-[#141e33] hover:text-slate-200'}"
				>
					<Users class="h-4 w-4 shrink-0 {isNavActive('/', 'shared') ? 'text-accent-400' : ''}" />
					<span class="truncate">{i18n.t('nav.shared')}</span>
				</a>
				<a
					href={navHref('trash')}
					onclick={() => (mobileOpen = false)}
					ondragover={(e) => onNavDragOver(e, 'trash')}
					ondragleave={() => {
						if (sidebarDropTarget === 'trash') sidebarDropTarget = null;
					}}
					ondrop={(e) => onNavDrop(e, 'trash')}
					class="flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition {sidebarDropTarget === 'trash'
						? 'bg-rose-500/25 text-white ring-2 ring-rose-400'
						: isNavActive('/', 'trash')
							? 'bg-[#19253c] text-white shadow-xs ring-1 ring-rose-500/40'
							: 'text-slate-400 hover:bg-[#141e33] hover:text-slate-200'}"
				>
					<Trash2 class="h-4 w-4 shrink-0 {isNavActive('/', 'trash') || sidebarDropTarget === 'trash' ? 'text-rose-400' : ''}" />
					<span class="truncate">{i18n.t('nav.trash')}</span>
				</a>
			</div>
		</nav>

		<!-- User Footer: Account Card (Left) + Gap + Settings Button (Right) -->
		<div class="border-t border-[#1a253a] p-3 pb-safe">
			<div class="flex items-stretch gap-2">
				<div class="flex min-w-0 flex-1 items-center justify-between gap-1.5 rounded-xl bg-[#131c2e] p-2.5">
					<a
						href="/profile"
						onclick={() => (mobileOpen = false)}
						class="flex min-w-0 flex-1 items-center gap-2.5 hover:opacity-90"
					>
						{#if data.user.avatar_url}
							<img
								src={data.user.avatar_url}
								alt={data.user.full_name}
								class="h-8 w-8 shrink-0 rounded-full object-cover ring-1 ring-white/10"
							/>
						{:else}
							<div
								class="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-bold text-white"
								style="background-color: {data.user.avatar_color}"
							>
								{getInitials(data.user.full_name)}
							</div>
						{/if}
						<div class="min-w-0">
							<p class="truncate text-xs font-semibold text-white">{data.user.full_name}</p>
							<p class="truncate font-mono text-[10px] text-slate-400">@{data.user.username}</p>
						</div>
					</a>
					<button
						type="button"
						onclick={logout}
						class="shrink-0 rounded-lg p-1.5 text-slate-400 transition hover:bg-rose-500/15 hover:text-rose-400"
						title={i18n.t('nav.sign_out')}
						aria-label={i18n.t('nav.sign_out')}
					>
						<LogOut class="h-4 w-4" />
					</button>
				</div>

				<a
					href="/profile"
					onclick={() => (mobileOpen = false)}
					class="flex shrink-0 items-center justify-center rounded-xl bg-[#131c2e] px-3 transition {isNavActive('/profile')
						? 'text-accent-400 ring-1 ring-accent-500/40'
						: 'text-slate-400 hover:bg-[#19253c] hover:text-white'}"
					title={i18n.t('nav.settings')}
					aria-label={i18n.t('nav.settings')}
				>
					<Settings class="h-4 w-4" />
				</a>
			</div>
		</div>
	</aside>

	<!-- Main Content -->
	<div class="flex min-w-0 flex-1 flex-col overflow-hidden">
		<!-- Mobile Header -->
		<header class="flex shrink-0 items-center justify-between gap-2 border-b border-[#1a253a] bg-[#0e1525] px-3 py-2.5 lg:hidden">
			<button
				type="button"
				onclick={() => (mobileOpen = true)}
				class="shrink-0 rounded-lg p-2 text-slate-300 hover:bg-[#19253c]"
				aria-label="Abrir menu"
			>
				<Menu class="h-5 w-5" />
			</button>

			<button
				type="button"
				onclick={() => (mobileOpen = true)}
				class="flex min-w-0 items-center gap-2 rounded-lg px-2 py-1 hover:bg-[#141e33]"
			>
				{#if activeWs}
					<span
						class="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-white"
						style="background-color: {activeWs.color}"
					>
						<Layers class="h-3.5 w-3.5" />
					</span>
					<div class="min-w-0 text-left">
						<span class="block truncate text-xs font-bold text-white">{activeWs.name}</span>
						<span class="block truncate text-[10px] text-slate-400">{roleLabel(activeWs.role)}</span>
					</div>
				{:else}
					<div class="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-[#19253c]">
						<Layers class="h-3.5 w-3.5 text-slate-300" />
					</div>
					<span class="truncate text-sm font-bold text-white">{i18n.t('nav.no_workspace')}</span>
				{/if}
			</button>

			<div class="flex shrink-0 items-center gap-1.5">
				{#if hasRightPanel}
					<button
						type="button"
						onclick={() => toggleRightSidebar()}
						class="shrink-0 rounded-lg p-2 text-slate-300 hover:bg-[#19253c]"
						aria-label="Abrir painel de Apps e Administração"
					>
						<PanelRightOpen class="h-5 w-5" />
					</button>
				{/if}
				<a href="/profile" class="h-8 w-8 shrink-0 overflow-hidden rounded-full ring-1 ring-white/10">
					{#if data.user.avatar_url}
						<img src={data.user.avatar_url} alt={data.user.full_name} class="h-full w-full object-cover" />
					{:else}
						<div
							class="flex h-full w-full items-center justify-center text-[11px] font-bold text-white"
							style="background-color: {data.user.avatar_color}"
						>
							{getInitials(data.user.full_name)}
						</div>
					{/if}
				</a>
			</div>
		</header>

		<main class="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden overflow-y-auto">
			{@render children()}
		</main>

		<!-- Fixed Bottom Storage Status Bar (Dolphin-style, full width) -->
		<footer class="flex shrink-0 items-center gap-3 border-t border-[#1a253a] bg-[#0e1525] px-4 py-2 text-xs">
			{#if quotaStore.hasWorkspace}
				<span class="flex shrink-0 items-center gap-1.5 font-medium text-slate-300">
					<Database class="h-3.5 w-3.5 shrink-0 text-accent-400" />
					<span class="hidden max-w-36 truncate sm:inline">{quotaStore.workspaceName || 'Workspace'}</span>
				</span>
				<div class="h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-[#0b101b] ring-1 ring-[#1f2d45]">
					{#if quotaBarPercent > 0}
						<div
							class="h-full rounded-full transition-all duration-500 {quotaBarPercent > 85
								? 'bg-rose-500'
								: quotaBarPercent > 65
									? 'bg-amber-500'
									: 'bg-accent-500'}"
							style="width: {quotaBarPercent}%"
						></div>
					{/if}
				</div>
				<span class="shrink-0 font-mono text-[11px] text-slate-300">
					<strong class="font-semibold text-white">{formatBytes(quotaStore.usedBytes)}</strong>
					{i18n.t('nav.of')} {formatBytes(quotaStore.quotaBytes)}
					<span class="ml-1 text-slate-400">({quotaStore.quotaBytes < 0 ? '∞' : `${quotaBarPercent}%`})</span>
				</span>
			{:else}
				<span class="flex items-center gap-2 text-[11px] text-slate-400">
					<Database class="h-3.5 w-3.5 shrink-0 text-slate-500" />
					<span>{i18n.t('nav.quota_by_ws')}</span>
				</span>
			{/if}
		</footer>
	</div>

	{#if hasRightPanel}
		{#if rightOpen}
			<button
				type="button"
				onclick={() => toggleRightSidebar(false)}
				class="fixed inset-0 z-30 bg-black/60 backdrop-blur-xs lg:hidden"
				aria-label="Fechar painel lateral direito"
			></button>
		{/if}

		{#if rightOpen}
			<!-- Right Sidebar (Apps & Administration, collapsible on Desktop & Mobile) -->
			<aside class="fixed inset-y-0 right-0 z-40 flex w-[80vw] max-w-68 shrink-0 flex-col border-l border-[#1a253a] bg-[#0e1525] lg:static lg:w-60">
				<div class="flex items-center justify-between border-b border-[#1a253a] px-3.5 py-3">
					<span class="text-xs font-semibold uppercase tracking-wider text-slate-400">
						Extras
					</span>
					<button
						type="button"
						onclick={() => toggleRightSidebar(false)}
						class="rounded-lg p-1.5 text-slate-400 transition hover:bg-[#19253c] hover:text-white"
						title="Ocultar painel direito"
						aria-label="Ocultar painel direito"
					>
						<PanelRightClose class="h-4 w-4" />
					</button>
				</div>

				<nav class="flex-1 overflow-y-auto px-3 py-3">
					{#if data.plugins?.notes !== false || (data.user.role === 'admin' && data.plugins?.mc_servers !== false)}
						<div>
							<p class="mb-2 px-3 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
								{i18n.t('nav.apps_section')}
							</p>
							<div class="space-y-1">
								{#if data.plugins?.notes !== false}
									<a
										href={activeWs ? `/notes?ws=${encodeURIComponent(activeWs.id)}` : '/notes'}
										onclick={() => {
											if (typeof window !== 'undefined' && window.innerWidth < 1024) toggleRightSidebar(false);
										}}
										class="flex items-center justify-between rounded-xl px-3 py-2.5 text-sm font-medium transition {isNavActive('/notes')
											? 'bg-[#19253c] text-white shadow-xs ring-1 ring-accent-500/40'
											: 'text-slate-400 hover:bg-[#141e33] hover:text-slate-200'}"
									>
										<span class="flex min-w-0 items-center gap-3">
											<FileText class="h-4 w-4 shrink-0 {isNavActive('/notes') ? 'text-accent-400' : ''}" />
											<span class="truncate">{i18n.t('nav.notes')}</span>
										</span>
										<span class="shrink-0 rounded-md bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-emerald-300">
											.md
										</span>
									</a>
								{/if}
								{#if data.user.role === 'admin' && data.plugins?.mc_servers !== false}
									<a
										href="/minecraft"
										onclick={() => {
											if (typeof window !== 'undefined' && window.innerWidth < 1024) toggleRightSidebar(false);
										}}
										class="flex items-center justify-between rounded-xl px-3 py-2.5 text-sm font-medium transition {isNavActive('/minecraft')
											? 'bg-[#19253c] text-white shadow-xs ring-1 ring-accent-500/40'
											: 'text-slate-400 hover:bg-[#141e33] hover:text-slate-200'}"
									>
										<span class="flex min-w-0 items-center gap-3">
											<Server class="h-4 w-4 shrink-0 {isNavActive('/minecraft') ? 'text-accent-400' : ''}" />
											<span class="truncate">{i18n.t('nav.mc_servers')}</span>
										</span>
										<span class="shrink-0 rounded-md bg-accent-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-accent-300">
											UI
										</span>
									</a>
								{/if}
							</div>
						</div>
					{/if}

					{#if data.user.role === 'admin'}
						{#if data.plugins?.notes !== false || data.plugins?.mc_servers !== false}
							<div class="my-3 border-t border-[#1a253a]"></div>
						{/if}
						<div>
							<p class="mb-2 px-3 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
								{i18n.t('nav.admin_section')}
							</p>
							<div class="space-y-1">
								<a
									href="/admin"
									onclick={() => {
										if (typeof window !== 'undefined' && window.innerWidth < 1024) toggleRightSidebar(false);
									}}
									class="flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition {isNavActive('/admin')
										? 'bg-[#19253c] text-white shadow-xs ring-1 ring-accent-500/40'
										: 'text-slate-400 hover:bg-[#141e33] hover:text-slate-200'}"
								>
									<Shield class="h-4 w-4 shrink-0 {isNavActive('/admin') ? 'text-accent-400' : ''}" />
									<span class="truncate">{i18n.t('nav.admin_panel')}</span>
								</a>
								<a
									href="/plugins"
									onclick={() => {
										if (typeof window !== 'undefined' && window.innerWidth < 1024) toggleRightSidebar(false);
									}}
									class="flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition {isNavActive('/plugins')
										? 'bg-[#19253c] text-white shadow-xs ring-1 ring-accent-500/40'
										: 'text-slate-400 hover:bg-[#141e33] hover:text-slate-200'}"
								>
									<Puzzle class="h-4 w-4 shrink-0 {isNavActive('/plugins') ? 'text-accent-400' : ''}" />
									<span class="truncate">{i18n.t('nav.plugins')}</span>
								</a>
							</div>
						</div>
					{/if}
				</nav>
			</aside>
		{:else}
			<!-- Collapsed Right Sidebar Rail on Desktop -->
			<div class="hidden w-10 shrink-0 flex-col items-center border-l border-[#1a253a] bg-[#0e1525] py-3 lg:flex">
				<button
					type="button"
					onclick={() => toggleRightSidebar(true)}
					class="rounded-lg p-1.5 text-slate-400 transition hover:bg-[#19253c] hover:text-white"
					title="Mostrar painel direito"
					aria-label="Mostrar painel direito"
				>
					<PanelRightOpen class="h-4 w-4" />
				</button>
			</div>
		{/if}
	{/if}
</div>
