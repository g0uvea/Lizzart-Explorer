import { i18n } from '$lib/stores/i18n.svelte';

export function formatBytes(bytes: number): string {
	if (bytes < 0) return i18n.t('explorer.unlimited');
	if (bytes === 0) return '0 B';
	const units = ['B', 'KB', 'MB', 'GB', 'TB'];
	const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
	const val = bytes / Math.pow(1024, i);
	return `${val >= 100 || i === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[i]}`;
}

const dateFormatters = new Map<string, Intl.DateTimeFormat>();

function getDateFormatter(localeTag: string): Intl.DateTimeFormat {
	let fmt = dateFormatters.get(localeTag);
	if (fmt) return fmt;
	try {
		fmt = new Intl.DateTimeFormat(localeTag, {
			day: '2-digit',
			month: 'short',
			year: 'numeric',
			hour: '2-digit',
			minute: '2-digit'
		});
	} catch {
		fmt = new Intl.DateTimeFormat('en-US', {
			day: '2-digit',
			month: 'short',
			year: 'numeric',
			hour: '2-digit',
			minute: '2-digit'
		});
	}
	dateFormatters.set(localeTag, fmt);
	return fmt;
}

export function formatDate(iso: string | null | undefined): string {
	if (!iso) return '—';
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return '—';
	const localeTag = i18n.bcp47 || 'en-US';
	return getDateFormatter(localeTag).format(d);
}

export type FileCategory =
	| 'folder'
	| 'image'
	| 'video'
	| 'audio'
	| 'pdf'
	| 'code'
	| 'archive'
	| 'document'
	| 'other';

const IMAGE_EXTS = new Set([
	'png',
	'jpg',
	'jpeg',
	'jfif',
	'webp',
	'gif',
	'svg',
	'bmp',
	'avif',
	'heic',
	'heif',
	'tif',
	'tiff',
	'ico'
]);

const VIDEO_EXTS = new Set([
	'mp4',
	'webm',
	'mkv',
	'mov',
	'avi',
	'm4v',
	'wmv',
	'flv',
	'3gp',
	'mts',
	'm2ts',
	'ts',
	'hevc'
]);

const AUDIO_EXTS = new Set(['mp3', 'wav', 'ogg', 'flac', 'm4a', 'aac', 'opus', 'wma']);

export function getFileCategory(type: 'folder' | 'file', mime: string | null, name: string): FileCategory {
	if (type === 'folder') return 'folder';
	const m = (mime || '').toLowerCase();
	const ext = name.split('.').pop()?.toLowerCase() || '';

	if (m.startsWith('image/') || IMAGE_EXTS.has(ext)) return 'image';
	if (m.startsWith('video/') || VIDEO_EXTS.has(ext)) return 'video';
	if (m.startsWith('audio/') || AUDIO_EXTS.has(ext)) return 'audio';
	if (m === 'application/pdf' || ext === 'pdf') return 'pdf';
	if (
		['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz', 'jar'].includes(ext) ||
		m.includes('zip') ||
		m.includes('compressed') ||
		m.includes('archive')
	) {
		return 'archive';
	}
	if (
		[
			'js',
			'ts',
			'svelte',
			'html',
			'css',
			'json',
			'xml',
			'yaml',
			'yml',
			'toml',
			'sql',
			'py',
			'java',
			'rs',
			'go',
			'sh',
			'ps1',
			'properties',
			'ini',
			'env',
			'md',
			'txt',
			'log',
			'csv'
		].includes(ext) ||
		m.startsWith('text/') ||
		m === 'application/json'
	) {
		return 'code';
	}
	if (['doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'rtf'].includes(ext)) {
		return 'document';
	}
	return 'other';
}

export function needsWebImagePreview(mime: string | null, name: string): boolean {
	const m = (mime || '').toLowerCase();
	const ext = name.split('.').pop()?.toLowerCase() || '';
	if (
		m === 'image/heic' ||
		m === 'image/heif' ||
		m === 'image/heic-sequence' ||
		m === 'image/heif-sequence' ||
		m === 'image/tiff'
	) {
		return true;
	}
	return ext === 'heic' || ext === 'heif' || ext === 'tif' || ext === 'tiff';
}

export function isPreviewable(mime: string | null, name: string): boolean {
	const cat = getFileCategory('file', mime, name);
	return ['image', 'video', 'audio', 'pdf', 'code'].includes(cat);
}

export function getInitials(name: string): string {
	return name
		.trim()
		.split(/\s+/)
		.slice(0, 2)
		.map((part) => part[0]?.toUpperCase() || '')
		.join('');
}
