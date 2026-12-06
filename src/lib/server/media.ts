import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { ensureStorageDir, resolveDiskPath } from '$lib/server/storage';
import { getFfmpegBinary, getHeifConvertBinary, decodeHeifToJpegLocal } from '$lib/server/thumbnails';
import { withIoSlot } from '$lib/server/performance';

const MEDIA_SERVICE_URL =
	process.env.MEDIA_SERVICE_URL ||
	`http://${process.env.MEDIA_HOST || '127.0.0.1'}:${process.env.MEDIA_PORT || '3002'}`;

export interface ZigMediaCallResult<T = { ok: boolean }> {
	reachable: boolean;
	data: T | null;
}

export async function callZigMediaDetailed<T = { ok: boolean }>(
	endpoint: string,
	payload: Record<string, unknown>,
	timeoutMs = 30_000
): Promise<ZigMediaCallResult<T>> {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	try {
		const res = await fetch(`${MEDIA_SERVICE_URL}${endpoint}`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(payload),
			signal: controller.signal
		});
		if (!res.ok) {
			return { reachable: true, data: null };
		}
		return { reachable: true, data: (await res.json()) as T };
	} catch {
		return { reachable: false, data: null };
	} finally {
		clearTimeout(timer);
	}
}

export async function callZigMedia<T = { ok: boolean }>(
	endpoint: string,
	payload: Record<string, unknown>,
	timeoutMs = 30_000
): Promise<T | null> {
	const result = await callZigMediaDetailed<T>(endpoint, payload, timeoutMs);
	return result.data;
}

const inFlightTranscodes = new Map<string, Promise<string | null>>();
const inFlightImagePreviews = new Map<string, Promise<string | null>>();

function runFfmpegFallback(binary: string, args: string[], timeoutMs = 180_000): Promise<boolean> {
	return new Promise((resolve) => {
		const child = spawn(binary, args, { stdio: ['ignore', 'ignore', 'ignore'] });
		const timer = setTimeout(() => {
			child.kill('SIGKILL');
			resolve(false);
		}, timeoutMs);
		child.on('error', () => {
			clearTimeout(timer);
			resolve(false);
		});
		child.on('close', (code) => {
			clearTimeout(timer);
			resolve(code === 0);
		});
	});
}

async function fileReady(absPath: string, minBytes = 512): Promise<boolean> {
	try {
		const st = await fsp.stat(absPath);
		return st.size >= minBytes;
	} catch {
		return false;
	}
}

/**
 * Produces (and caches under storage/transcodes/) a universally playable H.264 (yuv420p) + AAC
 * MP4 (+faststart) preview for videos with incompatible codecs (e.g. iPhone HEVC .mov, 10-bit HDR, .mkv).
 * Delegates heavy processing to the native Zig `lizzart_media` service when running, with local fallback.
 */
export async function getOrCreateWebVideoPreview(params: {
	nodeId: string;
	diskPath: string;
	sha256: string | null;
}): Promise<string | null> {
	await ensureStorageDir();

	const cacheKey = `${params.nodeId}-${(params.sha256 || 'v1').slice(0, 16)}-web`;
	const relPath = path.join('transcodes', `${cacheKey}.mp4`).replace(/\\/g, '/');
	const outAbsPath = resolveDiskPath(relPath);

	if (await fileReady(outAbsPath, 512)) {
		return outAbsPath;
	}

	const existing = inFlightTranscodes.get(cacheKey);
	if (existing) return existing;

	const job = (async () => {
		const sourceAbsPath = resolveDiskPath(params.diskPath);
		try {
			await fsp.access(sourceAbsPath);
		} catch {
			return null;
		}

		// 1. Prefer dedicated Zig media daemon (offloads CPU/IO completely from Bun)
		const zigRes = await callZigMedia<{ ok: boolean }>(
			'/video/web-preview',
			{ source: sourceAbsPath, output: outAbsPath },
			190_000
		);
		if (zigRes?.ok && (await fileReady(outAbsPath, 512))) {
			return outAbsPath;
		}

		// 2. Fallback to local FFmpeg if Zig daemon is not running (e.g., local dev)
		return withIoSlot(async () => {
			if (await fileReady(outAbsPath, 512)) return outAbsPath;
			const binary = getFfmpegBinary();
			if (!binary) return null;

			const tmpAbsPath = `${outAbsPath}.tmp.mp4`;
			const commonVf =
				"scale='min(1920,iw)':'min(1080,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,format=yuv420p";

			let ok = await runFfmpegFallback(binary, [
				'-y',
				'-hide_banner',
				'-loglevel',
				'error',
				'-threads',
				'2',
				'-i',
				sourceAbsPath,
				'-map',
				'0:v:0',
				'-map',
				'0:a:0?',
				'-vf',
				commonVf,
				'-c:v',
				'libx264',
				'-preset',
				'veryfast',
				'-crf',
				'23',
				'-profile:v',
				'main',
				'-level',
				'4.1',
				'-c:a',
				'aac',
				'-b:a',
				'128k',
				'-ac',
				'2',
				'-movflags',
				'+faststart',
				tmpAbsPath
			]);

			if (!ok || !(await fileReady(tmpAbsPath, 512))) {
				ok = await runFfmpegFallback(binary, [
					'-y',
					'-hide_banner',
					'-loglevel',
					'error',
					'-threads',
					'2',
					'-i',
					sourceAbsPath,
					'-an',
					'-vf',
					commonVf,
					'-c:v',
					'libx264',
					'-preset',
					'veryfast',
					'-crf',
					'23',
					'-movflags',
					'+faststart',
					tmpAbsPath
				]);
			}

			if (ok && (await fileReady(tmpAbsPath, 512))) {
				await fsp.rename(tmpAbsPath, outAbsPath).catch(() => {});
				return outAbsPath;
			}
			await fsp.unlink(tmpAbsPath).catch(() => {});
			return null;
		});
	})().finally(() => {
		inFlightTranscodes.delete(cacheKey);
	});

	inFlightTranscodes.set(cacheKey, job);
	return job;
}

/**
 * Produces (and caches under storage/previews/) a universally viewable high-quality JPEG
 * preview for browser-incompatible image formats (e.g. iPhone .HEIC/.HEIF, .TIFF).
 * Delegates to the native Zig `lizzart_media` service when running, with local libheif/FFmpeg fallback.
 */
export async function getOrCreateWebImagePreview(params: {
	nodeId: string;
	diskPath: string;
	sha256: string | null;
	fileName?: string;
}): Promise<string | null> {
	await ensureStorageDir();

	const cacheKey = `${params.nodeId}-${(params.sha256 || 'v1').slice(0, 16)}-web`;
	const relPath = path.join('previews', `${cacheKey}.jpg`).replace(/\\/g, '/');
	const outAbsPath = resolveDiskPath(relPath);

	if (await fileReady(outAbsPath, 64)) {
		return outAbsPath;
	}

	const existing = inFlightImagePreviews.get(cacheKey);
	if (existing) return existing;

	const job = (async () => {
		const sourceAbsPath = resolveDiskPath(params.diskPath);
		try {
			await fsp.access(sourceAbsPath);
		} catch {
			return null;
		}

		// 1. Prefer dedicated Zig media daemon
		const zigRes = await callZigMediaDetailed<{ ok: boolean }>(
			'/image/web-preview',
			{ source: sourceAbsPath, output: outAbsPath },
			45_000
		);
		if (zigRes.data?.ok && (await fileReady(outAbsPath, 64))) {
			return outAbsPath;
		}
		if (zigRes.reachable) {
			return null;
		}

		// 2. Fallback to local libheif (`heif-convert`) + FFmpeg if Zig daemon is offline
		return withIoSlot(async () => {
			if (await fileReady(outAbsPath, 64)) return outAbsPath;
			const tmpJpg = `${outAbsPath}.tmp.jpg`;
			const lower = `${params.fileName || ''} ${sourceAbsPath}`.toLowerCase();
			const looksHeif = /\.(heic|heif)\b/.test(lower);

			if (looksHeif && getHeifConvertBinary()) {
				const decoded = await decodeHeifToJpegLocal(sourceAbsPath, tmpJpg, 90);
				if (decoded && (await fileReady(tmpJpg, 64))) {
					await fsp.rename(tmpJpg, outAbsPath).catch(() => {});
					return outAbsPath;
				}
			}

			const binary = getFfmpegBinary();
			if (binary) {
				const ok = await runFfmpegFallback(
					binary,
					[
						'-y',
						'-hide_banner',
						'-loglevel',
						'error',
						'-threads',
						'2',
						'-i',
						sourceAbsPath,
						'-frames:v',
						'1',
						'-q:v',
						'2',
						tmpJpg
					],
					35_000
				);
				if (ok && (await fileReady(tmpJpg, 64))) {
					await fsp.rename(tmpJpg, outAbsPath).catch(() => {});
					return outAbsPath;
				}
			}

			if (!looksHeif && getHeifConvertBinary()) {
				const decoded = await decodeHeifToJpegLocal(sourceAbsPath, tmpJpg, 90);
				if (decoded && (await fileReady(tmpJpg, 64))) {
					await fsp.rename(tmpJpg, outAbsPath).catch(() => {});
					return outAbsPath;
				}
			}

			await fsp.unlink(tmpJpg).catch(() => {});
			return null;
		});
	})().finally(() => {
		inFlightImagePreviews.delete(cacheKey);
	});

	inFlightImagePreviews.set(cacheKey, job);
	return job;
}

export function isLocalFileReadable(absPath: string): boolean {
	try {
		fs.accessSync(absPath, fs.constants.R_OK);
		return true;
	} catch {
		return false;
	}
}
