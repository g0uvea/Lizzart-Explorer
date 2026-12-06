import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import ffmpegStatic from 'ffmpeg-static';
import { ensureStorageDir, resolveDiskPath } from '$lib/server/storage';
import { withIoSlot } from '$lib/server/performance';
import { callZigMedia, callZigMediaDetailed } from '$lib/server/media';

let cachedFfmpegBin: string | null = null;
let cachedHeifConvertBin: string | null | undefined = undefined;

export function getFfmpegBinary(): string | null {
	if (cachedFfmpegBin) return cachedFfmpegBin;

	const systemCandidates = [
		'/usr/bin/ffmpeg',
		'/usr/local/bin/ffmpeg',
		typeof ffmpegStatic === 'string' ? ffmpegStatic : ''
	].filter(Boolean);

	for (const candidate of systemCandidates) {
		try {
			fs.accessSync(candidate, fs.constants.X_OK);
			cachedFfmpegBin = candidate;
			return candidate;
		} catch {
			// continue checking
		}
	}

	return null;
}

export function getHeifConvertBinary(): string | null {
	if (cachedHeifConvertBin !== undefined) return cachedHeifConvertBin;

	const candidates = [
		process.env.HEIF_CONVERT_BIN || '',
		'/usr/bin/heif-convert',
		'/usr/local/bin/heif-convert'
	].filter(Boolean);

	for (const candidate of candidates) {
		try {
			fs.accessSync(candidate, fs.constants.X_OK);
			cachedHeifConvertBin = candidate;
			return candidate;
		} catch {
			// continue checking
		}
	}

	cachedHeifConvertBin = null;
	return null;
}

export async function decodeHeifToJpegLocal(
	sourceAbsPath: string,
	outJpgPath: string,
	quality = 90
): Promise<boolean> {
	const bin = getHeifConvertBinary();
	if (!bin) return false;

	const ok = await runFfmpeg(bin, ['-q', String(quality), sourceAbsPath, outJpgPath]);
	if (ok && (await fileHasBytes(outJpgPath))) {
		return true;
	}

	if (outJpgPath.endsWith('.jpg')) {
		const stem = outJpgPath.slice(0, -4);
		const firstImg = `${stem}-1.jpg`;
		if (await fileHasBytes(firstImg)) {
			await fsp.rename(firstImg, outJpgPath).catch(() => {});
			for (let idx = 2; idx <= 6; idx++) {
				await fsp.unlink(`${stem}-${idx}.jpg`).catch(() => {});
			}
			return fileHasBytes(outJpgPath);
		}
	}

	await fsp.unlink(outJpgPath).catch(() => {});
	return false;
}

function runFfmpeg(binary: string, args: string[]): Promise<boolean> {
	return new Promise((resolve) => {
		const child = spawn(binary, args, {
			stdio: ['ignore', 'ignore', 'ignore']
		});
		const timer = setTimeout(() => {
			child.kill('SIGKILL');
			resolve(false);
		}, 15_000);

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

// Track in-flight thumbnail generations by key so concurrent requests await the same FFmpeg process
const inFlightThumbs = new Map<string, Promise<string | null>>();

/**
 * Generates (and caches on disk under `storage/thumbs/`) a lightweight 300x300 center-cropped
 * JPEG thumbnail for both Videos and Photos using FFmpeg.
 */
export async function getOrCreateSquareThumbnail(params: {
	nodeId: string;
	diskPath: string;
	sha256: string | null;
	category: 'image' | 'video';
}): Promise<string | null> {
	await ensureStorageDir();

	const cacheKey = `${params.nodeId}-${(params.sha256 || 'v1').slice(0, 16)}-400`;
	const webpRelPath = path.join('thumbs', `${cacheKey}.webp`).replace(/\\/g, '/');
	const webpAbsPath = resolveDiskPath(webpRelPath);
	const jpgRelPath = path.join('thumbs', `${cacheKey}.jpg`).replace(/\\/g, '/');
	const jpgAbsPath = resolveDiskPath(jpgRelPath);

	if (await fileHasBytes(webpAbsPath)) return webpAbsPath;
	if (await fileHasBytes(jpgAbsPath)) return jpgAbsPath;

	const existingJob = inFlightThumbs.get(cacheKey);
	if (existingJob) {
		return existingJob;
	}

	const job = (async () => {
		const sourceAbsPath = resolveDiskPath(params.diskPath);
		try {
			await fsp.access(sourceAbsPath);
		} catch {
			return null;
		}

		// 1. Delegate to dedicated native Zig media daemon (Lanczos + unsharp + WebP q82 + libheif)
		const zigWebp = await callZigMediaDetailed<{ ok: boolean }>(
			'/thumb',
			{
				source: sourceAbsPath,
				output: webpAbsPath,
				kind: params.category,
				size: 400
			},
			25_000
		);
		if (zigWebp.data?.ok && (await fileHasBytes(webpAbsPath))) {
			return webpAbsPath;
		}

		// If Zig daemon IS reachable, try crisp JPEG once (in case libwebp is unavailable),
		// then stop instead of spawning redundant local FFmpeg fallbacks.
		if (zigWebp.reachable) {
			const zigJpg = await callZigMediaDetailed<{ ok: boolean }>(
				'/thumb',
				{
					source: sourceAbsPath,
					output: jpgAbsPath,
					kind: params.category,
					size: 400
				},
				25_000
			);
			if (zigJpg.data?.ok && (await fileHasBytes(jpgAbsPath))) {
				return jpgAbsPath;
			}
			return null;
		}

		// 2. Fallback to local FFmpeg (+ heif-convert) only when Zig daemon is not running (e.g. local dev)
		return withIoSlot(async () => {
			if (await fileHasBytes(webpAbsPath)) return webpAbsPath;
			if (await fileHasBytes(jpgAbsPath)) return jpgAbsPath;
			const binary = getFfmpegBinary();
			if (!binary) return null;

			const vf =
				'scale=400:400:force_original_aspect_ratio=increase:flags=lanczos+accurate_rnd+full_chroma_int,crop=400:400,unsharp=3:3:0.45:3:3:0.0';
			const tempWebp = `${webpAbsPath}.tmp.webp`;
			const heifTmp = `${webpAbsPath}.heif.jpg`;
			let effectiveSource = sourceAbsPath;

			const isHeif = /\.(heic|heif)$/i.test(sourceAbsPath);
			if (params.category === 'image' && isHeif && getHeifConvertBinary()) {
				if (await decodeHeifToJpegLocal(sourceAbsPath, heifTmp, 90)) {
					effectiveSource = heifTmp;
				}
			}

			try {
				let ok = false;
				if (params.category === 'video') {
					ok = await runFfmpeg(binary, [
						'-y',
						'-threads',
						'1',
						'-ss',
						'00:00:01.000',
						'-i',
						effectiveSource,
						'-an',
						'-sn',
						'-dn',
						'-frames:v',
						'1',
						'-vf',
						vf,
						'-c:v',
						'libwebp',
						'-quality',
						'82',
						'-compression_level',
						'5',
						'-preset',
						'photo',
						tempWebp
					]);
					if (!ok || !(await fileHasBytes(tempWebp))) {
						ok = await runFfmpeg(binary, [
							'-y',
							'-threads',
							'1',
							'-ss',
							'00:00:00.000',
							'-i',
							effectiveSource,
							'-an',
							'-sn',
							'-dn',
							'-frames:v',
							'1',
							'-vf',
							vf,
							'-c:v',
							'libwebp',
							'-quality',
							'82',
							'-compression_level',
							'5',
							'-preset',
							'photo',
							tempWebp
						]);
					}
				} else {
					ok = await runFfmpeg(binary, [
						'-y',
						'-threads',
						'1',
						'-i',
						effectiveSource,
						'-frames:v',
						'1',
						'-vf',
						vf,
						'-c:v',
						'libwebp',
						'-quality',
						'82',
						'-compression_level',
						'5',
						'-preset',
						'photo',
						tempWebp
					]);

					// Fallback for extensionless HEIC blobs
					if ((!ok || !(await fileHasBytes(tempWebp))) && !isHeif && getHeifConvertBinary()) {
						if (await decodeHeifToJpegLocal(sourceAbsPath, heifTmp, 90)) {
							effectiveSource = heifTmp;
							ok = await runFfmpeg(binary, [
								'-y',
								'-threads',
								'1',
								'-i',
								effectiveSource,
								'-frames:v',
								'1',
								'-vf',
								vf,
								'-c:v',
								'libwebp',
								'-quality',
								'82',
								'-compression_level',
								'5',
								'-preset',
								'photo',
								tempWebp
							]);
						}
					}
				}

				if (ok && (await fileHasBytes(tempWebp))) {
					await fsp.rename(tempWebp, webpAbsPath).catch(() => {});
					return webpAbsPath;
				}
				await fsp.unlink(tempWebp).catch(() => {});

				// JPEG fallback if local ffmpeg lacks libwebp
				const tempJpg = `${jpgAbsPath}.tmp.jpg`;
				const okJpg = await runFfmpeg(binary, [
					'-y',
					'-threads',
					'1',
					...(params.category === 'video' ? ['-ss', '00:00:00.000'] : []),
					'-i',
					effectiveSource,
					'-an',
					'-sn',
					'-dn',
					'-frames:v',
					'1',
					'-vf',
					vf,
					'-q:v',
					'3',
					tempJpg
				]);

				if (okJpg && (await fileHasBytes(tempJpg))) {
					await fsp.rename(tempJpg, jpgAbsPath).catch(() => {});
					return jpgAbsPath;
				}
				await fsp.unlink(tempJpg).catch(() => {});
				return null;
			} finally {
				await fsp.unlink(heifTmp).catch(() => {});
			}
		});
	})().finally(() => {
		inFlightThumbs.delete(cacheKey);
	});

	inFlightThumbs.set(cacheKey, job);
	return job;
}

async function fileHasBytes(absPath: string): Promise<boolean> {
	try {
		const st = await fsp.stat(absPath);
		return st.size > 64;
	} catch {
		return false;
	}
}

/**
 * Compresses and resizes an uploaded avatar to a lightweight 160x160 WebP (preserving alpha)
 * or JPEG fallback, returning the new relative path on success.
 */
export async function optimizeAvatarImage(relPath: string): Promise<string | null> {
	const sourceAbs = resolveDiskPath(relPath);
	const parsed = path.posix.parse(relPath);
	const webpRel = `${parsed.dir}/${parsed.name}.webp`;
	const webpAbs = resolveDiskPath(webpRel);
	const jpgRel = `${parsed.dir}/${parsed.name}.jpg`;
	const jpgAbs = resolveDiskPath(jpgRel);

	// 1. Prefer native Zig media daemon
	const zigRes = await callZigMedia<{ ok: boolean; format?: string }>(
		'/image/avatar',
		{
			source: sourceAbs,
			output_webp: webpAbs,
			output_jpg: jpgAbs
		},
		25_000
	);
	if (zigRes?.ok) {
		if (zigRes.format === 'webp' && (await fileHasBytes(webpAbs))) return webpRel;
		if (await fileHasBytes(jpgAbs)) return jpgRel;
	}

	const binary = getFfmpegBinary();
	if (!binary) return null;

	const tmpWebp = `${webpAbs}.tmp.webp`;
	const vf = 'scale=160:160:force_original_aspect_ratio=increase:flags=fast_bilinear,crop=160:160';

	const okWebp = await withIoSlot(() =>
		runFfmpeg(binary, [
			'-y',
			'-threads',
			'1',
			'-i',
			sourceAbs,
			'-frames:v',
			'1',
			'-vf',
			vf,
			'-c:v',
			'libwebp',
			'-quality',
			'78',
			'-compression_level',
			'4',
			tmpWebp
		])
	);

	if (okWebp && (await fileHasBytes(tmpWebp))) {
		await fsp.rename(tmpWebp, webpAbs).catch(() => {});
		if (webpAbs !== sourceAbs) {
			await fsp.unlink(sourceAbs).catch(() => {});
		}
		return webpRel;
	}
	await fsp.unlink(tmpWebp).catch(() => {});

	const tmpJpg = `${jpgAbs}.tmp.jpg`;

	const okJpg = await withIoSlot(() =>
		runFfmpeg(binary, [
			'-y',
			'-threads',
			'1',
			'-i',
			sourceAbs,
			'-frames:v',
			'1',
			'-vf',
			vf,
			'-q:v',
			'5',
			tmpJpg
		])
	);

	if (okJpg && (await fileHasBytes(tmpJpg))) {
		await fsp.rename(tmpJpg, jpgAbs).catch(() => {});
		if (jpgAbs !== sourceAbs) {
			await fsp.unlink(sourceAbs).catch(() => {});
		}
		return jpgRel;
	}
	await fsp.unlink(tmpJpg).catch(() => {});
	return null;
}
