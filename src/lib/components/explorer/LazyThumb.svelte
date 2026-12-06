<script lang="ts">
	import FileIcon from '$lib/components/explorer/FileIcon.svelte';
	import {
		isThumbFailed,
		isThumbLoaded,
		markThumbFailed,
		markThumbLoaded,
		observeThumb,
		releaseThumbSlot
	} from '$lib/components/explorer/thumbQueue';
	import { Play } from 'lucide-svelte';

	interface Props {
		src: string;
		alt: string;
		type: 'folder' | 'file';
		mime: string | null;
		name: string;
		isVideo?: boolean;
	}

	let { src, alt, type, mime, name, isVideo = false }: Props = $props();

	let containerEl = $state<HTMLDivElement | null>(null);
	let activeSrc = $state<string | null>(null);
	let loaded = $state(false);
	let failed = $state(false);

	$effect(() => {
		const url = src;
		const el = containerEl;

		if (isThumbFailed(url)) {
			failed = true;
			loaded = false;
			activeSrc = null;
			return;
		}

		if (isThumbLoaded(url)) {
			failed = false;
			loaded = true;
			activeSrc = url;
			return;
		}

		failed = false;
		loaded = false;
		activeSrc = null;

		if (!el) return;
		const cleanup = observeThumb(el, url, () => {
			activeSrc = url;
		});
		return cleanup;
	});

	function handleLoad() {
		loaded = true;
		failed = false;
		markThumbLoaded(src);
		if (containerEl) releaseThumbSlot(containerEl);
	}

	function handleError() {
		failed = true;
		loaded = false;
		markThumbFailed(src);
		if (containerEl) releaseThumbSlot(containerEl);
	}
</script>

<div bind:this={containerEl} class="relative flex h-full w-full items-center justify-center">
	{#if !failed && activeSrc}
		<img
			src={activeSrc}
			{alt}
			decoding="async"
			draggable="false"
			onload={handleLoad}
			onerror={handleError}
			class="h-full w-full object-cover transition-opacity duration-200 {loaded
				? 'opacity-100'
				: 'opacity-0'}"
		/>
	{/if}

	{#if !loaded || failed}
		<div class="pointer-events-none absolute inset-0 flex items-center justify-center">
			<FileIcon {type} {mime} {name} size="lg" />
		</div>
	{/if}

	{#if isVideo && loaded && !failed}
		<div class="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/25">
			<div class="flex h-10 w-10 items-center justify-center rounded-full bg-black/65 text-white shadow-lg ring-1 ring-white/20">
				<Play class="ml-0.5 h-4 w-4 fill-white" />
			</div>
		</div>
	{/if}
</div>
