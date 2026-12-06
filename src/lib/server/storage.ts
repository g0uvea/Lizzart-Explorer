import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import type { RowDataPacket } from 'mysql2/promise';
import { getPool } from '$lib/server/db';
import { getPerformanceConfig, withIoSlot } from '$lib/server/performance';
import {
	callZigStorageJson,
	zigWriteBlobBuffer,
	zigWriteChunkStream
} from '$lib/server/storageClient';

export const MIN_UPLOAD_CHUNK_BYTES = 8 * 1024 * 1024; // 8 MB
export const MAX_UPLOAD_CHUNK_BYTES = 20 * 1024 * 1024; // 20 MB
export const MIN_FREE_DISK_BYTES = 512 * 1024 * 1024; // 512 MB safety reserve so MariaDB never hits ENOSPC

export async function getDiskFreeBytes(): Promise<number | null> {
	try {
		await ensureStorageDir();
		if (typeof fsp.statfs === 'function') {
			const stats = await fsp.statfs(storageRootResolved);
			return Number(stats.bavail) * Number(stats.bsize);
		}
	} catch {
		// ignore statfs errors on unsupported filesystems
	}
	return null;
}

let storageRootRaw = process.env.STORAGE_ROOT || './storage';
let storageRootResolved = path.resolve(process.cwd(), storageRootRaw);

export function getStorageRootRaw(): string {
	return storageRootRaw;
}

export function getStorageRoot(): string {
	return storageRootResolved;
}

export function setStorageRoot(nextPath: string): string {
	storageRootRaw = nextPath.trim() || './storage';
	storageRootResolved = path.resolve(process.cwd(), storageRootRaw);
	return storageRootResolved;
}

export async function inspectStorageDirectory(candidatePath: string): Promise<{
	ok: boolean;
	resolvedPath: string;
	freeBytes?: number;
	totalBytes?: number;
	error?: string;
}> {
	const resolved = path.resolve(process.cwd(), candidatePath.trim() || './storage');
	try {
		await fsp.mkdir(resolved, { recursive: true });
		const probe = path.join(resolved, `.lizzart-probe-${Date.now()}`);
		await fsp.writeFile(probe, 'ok');
		await fsp.unlink(probe);

		let freeBytes: number | undefined;
		let totalBytes: number | undefined;
		if (typeof fsp.statfs === 'function') {
			const stats = await fsp.statfs(resolved);
			freeBytes = Number(stats.bavail) * Number(stats.bsize);
			totalBytes = Number(stats.blocks) * Number(stats.bsize);
		}
		return { ok: true, resolvedPath: resolved, freeBytes, totalBytes };
	} catch (err) {
		return {
			ok: false,
			resolvedPath: resolved,
			error:
				err instanceof Error ? err.message : 'Diretório inacessível ou sem permissão de escrita.'
		};
	}
}

async function copyDirRecursive(src: string, dest: string): Promise<number> {
	let movedCount = 0;
	let entries: fs.Dirent[];
	try {
		entries = await fsp.readdir(src, { withFileTypes: true });
	} catch {
		return 0;
	}
	await fsp.mkdir(dest, { recursive: true });
	for (const entry of entries) {
		const sPath = path.join(src, entry.name);
		const dPath = path.join(dest, entry.name);
		if (entry.isDirectory()) {
			movedCount += await copyDirRecursive(sPath, dPath);
		} else {
			await fsp.copyFile(sPath, dPath);
			movedCount++;
		}
	}
	return movedCount;
}

export async function migrateStorageDirectory(
	oldResolved: string,
	newResolved: string
): Promise<number> {
	if (path.resolve(oldResolved) === path.resolve(newResolved)) return 0;
	let total = 0;
	for (const sub of ['workspaces', 'blobs', 'avatars', 'backups', 'thumbs', 'previews']) {
		const src = path.join(oldResolved, sub);
		const dst = path.join(newResolved, sub);
		total += await copyDirRecursive(src, dst);
	}
	return total;
}

export async function ensureStorageDir(): Promise<void> {
	await Promise.all([
		fsp.mkdir(path.join(storageRootResolved, 'workspaces'), { recursive: true }),
		fsp.mkdir(path.join(storageRootResolved, 'blobs'), { recursive: true }),
		fsp.mkdir(path.join(storageRootResolved, 'chunks'), { recursive: true }),
		fsp.mkdir(path.join(storageRootResolved, 'avatars'), { recursive: true }),
		fsp.mkdir(path.join(storageRootResolved, 'backups'), { recursive: true }),
		fsp.mkdir(path.join(storageRootResolved, 'thumbs'), { recursive: true }),
		fsp.mkdir(path.join(storageRootResolved, 'previews'), { recursive: true }),
		fsp.mkdir(path.join(storageRootResolved, 'transcodes'), { recursive: true })
	]);
}

const SAFE_WORKSPACE_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;

export function isValidWorkspaceId(workspaceId: string | undefined | null): workspaceId is string {
	return typeof workspaceId === 'string' && SAFE_WORKSPACE_ID_RE.test(workspaceId);
}

/**
 * Produces a strictly ASCII, path-safe suffix (preserving extension) so files stored inside
 * `workspaces/<workspace_id>/` are human-readable on disk while preventing collisions and
 * keeping JSON/filesystem paths 100% safe across Linux, Windows, and Zig.
 */
export function sanitizeDiskFileSuffix(fileName?: string | null): string {
	if (!fileName || typeof fileName !== 'string') return '';
	const ascii = fileName
		.normalize('NFD')
		.replace(/[\u0300-\u036f]/g, '')
		.trim();
	const parsed = path.posix.parse(ascii.replace(/\\/g, '/'));
	const cleanBase = parsed.name
		.replace(/[^a-zA-Z0-9._-]+/g, '_')
		.replace(/_{2,}/g, '_')
		.replace(/^[._-]+|[._-]+$/g, '')
		.slice(0, 64);
	const cleanExt = parsed.ext
		.replace(/[^a-zA-Z0-9.]+/g, '')
		.replace(/\.{2,}/g, '.')
		.slice(0, 16);
	const combined = `${cleanBase}${cleanExt}`.replace(/^\.+/, '');
	if (!combined || combined === '.' || combined === '..') return '';
	return combined;
}

export function getWorkspaceStorageRelDir(workspaceId: string): string {
	if (!isValidWorkspaceId(workspaceId)) {
		throw new Error('ID de workspace inválido para diretório em disco.');
	}
	return path.posix.join('workspaces', workspaceId);
}

export function getWorkspaceStorageAbsDir(workspaceId: string): string {
	return resolveDiskPath(getWorkspaceStorageRelDir(workspaceId));
}

export async function workspaceDirExists(workspaceId: string): Promise<boolean> {
	if (!isValidWorkspaceId(workspaceId)) return false;
	try {
		const st = await fsp.stat(getWorkspaceStorageAbsDir(workspaceId));
		return st.isDirectory();
	} catch {
		return false;
	}
}

export async function ensureWorkspaceDir(workspaceId: string): Promise<{
	relDir: string;
	absDir: string;
}> {
	const relDir = getWorkspaceStorageRelDir(workspaceId);
	const absDir = resolveDiskPath(relDir);

	await callZigStorageJson<{ ok: boolean }>('/workspaces/ensure', { workspaceId });
	await ensureStorageDir();
	await fsp.mkdir(absDir, { recursive: true });

	return { relDir, absDir };
}

export async function removeWorkspaceDir(workspaceId: string): Promise<void> {
	if (!isValidWorkspaceId(workspaceId)) return;
	const relPrefix = `${getWorkspaceStorageRelDir(workspaceId)}/`;
	const db = getPool();
	const [rows] = await db.query<RowDataPacket[]>(
		'SELECT COUNT(*) AS refs FROM storage_nodes WHERE disk_path LIKE ?',
		[`${relPrefix}%`]
	);
	if (Number(rows[0]?.refs ?? 0) > 0) return;

	try {
		const absDir = getWorkspaceStorageAbsDir(workspaceId);
		await fsp.rm(absDir, { recursive: true, force: true });
	} catch {
		// Directory already removed or missing
	}
}

export function sanitizeFileName(name: string): string {
	const trimmed = name.trim().replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
	return trimmed.slice(0, 240) || 'arquivo_sem_nome';
}

export function resolveDiskPath(relativePath: string): string {
	const full = path.resolve(storageRootResolved, relativePath);
	if (!full.startsWith(storageRootResolved + path.sep) && full !== storageRootResolved) {
		throw new Error('Caminho de armazenamento inválido');
	}
	return full;
}

export async function createChunkTempFile(uploadId: string): Promise<string> {
	const zigRes = await callZigStorageJson<{ ok: boolean; tempPath?: string }>('/chunks/create', {
		uploadId
	});
	if (zigRes?.ok && zigRes.tempPath) {
		return zigRes.tempPath;
	}

	await ensureStorageDir();
	const relPath = path.join('chunks', `${uploadId}.part`).replace(/\\/g, '/');
	const absPath = resolveDiskPath(relPath);
	const handle = await fsp.open(absPath, 'a');
	await handle.close();
	return relPath;
}

/**
 * Truncates unconfirmed trailing bytes on a .part file after an abrupt power outage or crash
 * so resuming always starts cleanly from the exact durable byte boundary.
 */
export async function truncateTempFile(tempRelPath: string, safeSize: number): Promise<void> {
	const zigRes = await callZigStorageJson<{ ok: boolean }>('/chunks/truncate', {
		path: tempRelPath,
		size: safeSize
	});
	if (zigRes?.ok) return;

	const absPath = resolveDiskPath(tempRelPath);
	const handle = await fsp.open(absPath, 'r+');
	try {
		await handle.truncate(safeSize);
		await handle.datasync();
	} finally {
		await handle.close();
	}
}

/**
 * Streams an incoming chunk directly to disk at `offset` without loading the entire 20 MB chunk
 * into server RAM, optionally verifies SHA-256, and flushes with `datasync()` for power-loss durability.
 */
export async function writeChunkStreamAtOffset(params: {
	tempRelPath: string;
	offset: number;
	totalBytes: number;
	body: ReadableStream<Uint8Array>;
	maxChunkBytes?: number;
	expectedSha256?: string | null;
}): Promise<{ bytesWritten: number; sha256: string }> {
	const maxAllowed = params.maxChunkBytes ?? MAX_UPLOAD_CHUNK_BYTES;

	// Prefer native Zig storage engine (streams directly to disk with positional writes + fsync).
	// Tee the stream so if Zig is unavailable or crashes mid-request, the Node/Bun fallback
	// still receives an unlocked, unread stream.
	const [zigBody, fallbackBody] = params.body.tee();
	const zigAttempt = await zigWriteChunkStream({
		tempRelPath: params.tempRelPath,
		offset: params.offset,
		totalBytes: params.totalBytes,
		maxChunkBytes: maxAllowed,
		expectedSha256: params.expectedSha256,
		body: zigBody
	});
	if (zigAttempt) {
		await fallbackBody.cancel().catch(() => {});
		if (zigAttempt.ok) {
			return { bytesWritten: zigAttempt.bytesWritten, sha256: zigAttempt.sha256 };
		}
		const msg =
			zigAttempt.error === 'checksum_mismatch'
				? 'Falha de integridade SHA-256 no bloco recebido. Reenvie o chunk.'
				: zigAttempt.error === 'chunk_too_large'
					? `Chunk excede o limite máximo de ${Math.round(maxAllowed / (1024 * 1024))} MB.`
					: zigAttempt.error === 'exceeds_total'
						? 'Chunk ultrapassa o tamanho total declarado do arquivo.'
						: 'Erro ao gravar chunk no armazenamento.';
		throw Object.assign(new Error(msg), { statusCode: zigAttempt.status });
	}
	await zigBody.cancel().catch(() => {});

	return withIoSlot(async () => {
		await ensureStorageDir();
		const absPath = resolveDiskPath(params.tempRelPath);
		const handle = await fsp.open(absPath, 'r+').catch(async () => fsp.open(absPath, 'w+'));

		let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
		try {
			let written = 0;
			const hash = crypto.createHash('sha256');
			reader = fallbackBody.getReader();

			while (true) {
				const { done, value } = await reader.read();
				if (done) break;
				if (!value || value.byteLength === 0) continue;

				if (written + value.byteLength > maxAllowed) {
					throw Object.assign(
						new Error(`Chunk excede o limite máximo de ${Math.round(maxAllowed / (1024 * 1024))} MB.`),
						{ statusCode: 413 }
					);
				}
				if (params.offset + written + value.byteLength > params.totalBytes) {
					throw Object.assign(
						new Error('Chunk ultrapassa o tamanho total declarado do arquivo.'),
						{ statusCode: 400 }
					);
				}

				hash.update(value);
				await handle.write(value, 0, value.byteLength, params.offset + written);
				written += value.byteLength;
			}

			const computedSha = hash.digest('hex');
			if (
				params.expectedSha256 &&
				params.expectedSha256.toLowerCase() !== computedSha.toLowerCase()
			) {
				// Roll back unverified trailing bytes if this chunk extended the file
				await handle.truncate(params.offset).catch(() => {});
				throw Object.assign(
					new Error('Falha de integridade SHA-256 no bloco recebido. Reenvie o chunk.'),
					{ statusCode: 422 }
				);
			}

			// Flush written bytes to persistent storage so power outages never corrupt confirmed offsets
			await handle.datasync();
			return { bytesWritten: written, sha256: computedSha };
		} catch (err) {
			await reader?.cancel().catch(() => {});
			throw err;
		} finally {
			await handle.close().catch(() => {});
		}
	});
}

function buildBlobRelativeLocation(options?: {
	workspaceId?: string;
	fileName?: string;
}): { relDir: string; relPath: string } {
	const id = crypto.randomUUID();
	if (isValidWorkspaceId(options?.workspaceId)) {
		const relDir = getWorkspaceStorageRelDir(options.workspaceId);
		const suffix = sanitizeDiskFileSuffix(options?.fileName);
		const diskFileName = suffix ? `${id}_${suffix}` : id;
		return {
			relDir,
			relPath: path.posix.join(relDir, diskFileName)
		};
	}

	const prefix = id.slice(0, 2);
	const relDir = path.posix.join('blobs', prefix);
	return {
		relDir,
		relPath: path.posix.join(relDir, id)
	};
}

export async function finalizeChunkTempFile(
	tempRelPath: string,
	options?: { workspaceId?: string; fileName?: string }
): Promise<{
	diskPath: string;
	sizeBytes: number;
	sha256: string;
}> {
	const workspaceId = isValidWorkspaceId(options?.workspaceId) ? options.workspaceId : undefined;
	const safeFileName = sanitizeDiskFileSuffix(options?.fileName);

	const zigPayload: Record<string, unknown> = { path: tempRelPath };
	if (workspaceId) zigPayload.workspaceId = workspaceId;
	if (safeFileName) zigPayload.fileName = safeFileName;

	const zigRes = await callZigStorageJson<{
		ok: boolean;
		diskPath?: string;
		sizeBytes?: number;
		sha256?: string;
	}>('/chunks/finalize', zigPayload, 180_000);
	if (zigRes?.ok && zigRes.diskPath && typeof zigRes.sizeBytes === 'number' && zigRes.sha256) {
		return {
			diskPath: zigRes.diskPath,
			sizeBytes: zigRes.sizeBytes,
			sha256: zigRes.sha256
		};
	}

	return withIoSlot(async () => {
		await ensureStorageDir();
		const absTemp = resolveDiskPath(tempRelPath);
		const stat = await fsp.stat(absTemp);
		const hwm = getPerformanceConfig().streamHighWaterMark;

		const sha256 = await new Promise<string>((resolve, reject) => {
			const hash = crypto.createHash('sha256');
			const rs = fs.createReadStream(absTemp, { highWaterMark: hwm });
			rs.on('data', (chunk) => hash.update(chunk));
			rs.on('end', () => resolve(hash.digest('hex')));
			rs.on('error', reject);
		});

		const { relDir, relPath } = buildBlobRelativeLocation({ workspaceId, fileName: safeFileName });
		const absDir = resolveDiskPath(relDir);
		await fsp.mkdir(absDir, { recursive: true });

		const absFinal = resolveDiskPath(relPath);
		await fsp.rename(absTemp, absFinal);

		return {
			diskPath: relPath,
			sizeBytes: stat.size,
			sha256
		};
	});
}

export async function removeTempFile(tempRelPath: string | null): Promise<void> {
	if (!tempRelPath) return;
	const zigRes = await callZigStorageJson<{ ok: boolean }>('/chunks/remove', { path: tempRelPath });
	if (zigRes?.ok) return;
	try {
		await fsp.unlink(resolveDiskPath(tempRelPath));
	} catch {
		// ignore missing temp file
	}
}

export async function saveBufferAsBlob(
	buffer: Buffer,
	options?: { workspaceId?: string; fileName?: string }
): Promise<{
	diskPath: string;
	sizeBytes: number;
	sha256: string;
}> {
	const workspaceId = isValidWorkspaceId(options?.workspaceId) ? options.workspaceId : undefined;
	const safeFileName = sanitizeDiskFileSuffix(options?.fileName);

	const zigRes = await zigWriteBlobBuffer(buffer, {
		workspaceId,
		fileName: safeFileName || undefined
	});
	if (zigRes) return zigRes;

	return withIoSlot(async () => {
		await ensureStorageDir();
		const { relDir, relPath } = buildBlobRelativeLocation({ workspaceId, fileName: safeFileName });
		const absDir = resolveDiskPath(relDir);
		await fsp.mkdir(absDir, { recursive: true });

		const absPath = resolveDiskPath(relPath);
		await fsp.writeFile(absPath, buffer);
		const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');

		return {
			diskPath: relPath,
			sizeBytes: buffer.byteLength,
			sha256
		};
	});
}

export async function copyBlobToWorkspace(
	sourceDiskPath: string,
	targetWorkspaceId: string,
	fileName?: string
): Promise<{
	diskPath: string;
	sizeBytes: number;
}> {
	return withIoSlot(async () => {
		await ensureWorkspaceDir(targetWorkspaceId);
		const srcAbs = resolveDiskPath(sourceDiskPath);
		const stat = await fsp.stat(srcAbs);
		const { relPath } = buildBlobRelativeLocation({
			workspaceId: targetWorkspaceId,
			fileName
		});
		const dstAbs = resolveDiskPath(relPath);
		try {
			await fsp.copyFile(srcAbs, dstAbs, fs.constants.COPYFILE_FICLONE);
		} catch {
			await fsp.copyFile(srcAbs, dstAbs);
		}
		return {
			diskPath: relPath,
			sizeBytes: stat.size
		};
	});
}

export async function saveAvatarFile(userId: string, file: File): Promise<string> {
	await ensureStorageDir();
	const ext = (path.extname(file.name).toLowerCase() || '.png').replace(/[^.a-z0-9]/g, '');
	const safeExt = ['.png', '.jpg', '.jpeg', '.webp', '.gif'].includes(ext) ? ext : '.png';
	const relPath = path.join('avatars', `${userId}-${Date.now()}${safeExt}`).replace(/\\/g, '/');
	const absPath = resolveDiskPath(relPath);
	const buf = Buffer.from(await file.arrayBuffer());
	await fsp.writeFile(absPath, buf);
	return relPath;
}

export async function deleteDiskBlobIfUnreferenced(diskPath: string | null): Promise<void> {
	if (!diskPath) return;
	const db = getPool();
	const [rows] = await db.query<RowDataPacket[]>(
		'SELECT COUNT(*) AS refs FROM storage_nodes WHERE disk_path = ?',
		[diskPath]
	);
	const refs = Number(rows[0]?.refs ?? 0);
	if (refs === 0) {
		const zigRes = await callZigStorageJson<{ ok: boolean }>('/blobs/delete', { path: diskPath });
		if (zigRes?.ok) return;
		try {
			const absPath = resolveDiskPath(diskPath);
			await fsp.unlink(absPath);
		} catch {
			// File already removed or missing
		}
	}
}

export function detectMimeType(fileName: string, providedMime?: string): string {
	if (providedMime && providedMime !== 'application/octet-stream') {
		return providedMime;
	}
	const ext = path.extname(fileName).toLowerCase();
	const map: Record<string, string> = {
		'.png': 'image/png',
		'.jpg': 'image/jpeg',
		'.jpeg': 'image/jpeg',
		'.jfif': 'image/jpeg',
		'.gif': 'image/gif',
		'.webp': 'image/webp',
		'.svg': 'image/svg+xml',
		'.bmp': 'image/bmp',
		'.avif': 'image/avif',
		'.heic': 'image/heic',
		'.heif': 'image/heif',
		'.tif': 'image/tiff',
		'.tiff': 'image/tiff',
		'.ico': 'image/x-icon',
		'.mp4': 'video/mp4',
		'.webm': 'video/webm',
		'.mkv': 'video/x-matroska',
		'.mov': 'video/quicktime',
		'.avi': 'video/x-msvideo',
		'.mp3': 'audio/mpeg',
		'.wav': 'audio/wav',
		'.ogg': 'audio/ogg',
		'.flac': 'audio/flac',
		'.m4a': 'audio/mp4',
		'.opus': 'audio/opus',
		'.pdf': 'application/pdf',
		'.txt': 'text/plain',
		'.md': 'text/markdown',
		'.json': 'application/json',
		'.xml': 'application/xml',
		'.yaml': 'text/yaml',
		'.yml': 'text/yaml',
		'.toml': 'text/plain',
		'.ini': 'text/plain',
		'.properties': 'text/plain',
		'.log': 'text/plain',
		'.csv': 'text/csv',
		'.html': 'text/html',
		'.css': 'text/css',
		'.js': 'text/javascript',
		'.ts': 'text/typescript',
		'.svelte': 'text/plain',
		'.sql': 'text/plain',
		'.sh': 'text/x-shellscript',
		'.zip': 'application/zip',
		'.tar': 'application/x-tar',
		'.gz': 'application/gzip',
		'.7z': 'application/x-7z-compressed',
		'.rar': 'application/vnd.rar',
		'.jar': 'application/java-archive'
	};
	return map[ext] || providedMime || 'application/octet-stream';
}

export function createFileReadStream(
	relativePath: string,
	start?: number,
	end?: number
): fs.ReadStream {
	const absPath = resolveDiskPath(relativePath);
	const highWaterMark = getPerformanceConfig().streamHighWaterMark;
	return fs.createReadStream(
		absPath,
		start !== undefined ? { start, end, highWaterMark } : { highWaterMark }
	);
}

/**
 * Safely bridges a Node fs.ReadStream to a Web ReadableStream so client aborts
 * (e.g. navigating away mid-download/preview) never emit unhandled stream errors under Bun.
 */
export function nodeStreamToWebStream(stream: fs.ReadStream): ReadableStream<Uint8Array> {
	let closed = false;
	return new ReadableStream<Uint8Array>({
		start(controller) {
			stream.on('data', (chunk: Buffer | string) => {
				if (closed) return;
				try {
					const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
					controller.enqueue(bytes);
					if (controller.desiredSize !== null && controller.desiredSize <= 0) {
						stream.pause();
					}
				} catch {
					closed = true;
					stream.destroy();
				}
			});
			stream.on('end', () => {
				if (closed) return;
				closed = true;
				try {
					controller.close();
				} catch {
					// stream already closed
				}
			});
			stream.on('error', (err) => {
				if (closed) return;
				closed = true;
				try {
					controller.error(err);
				} catch {
					// stream already errored/closed
				}
			});
		},
		pull() {
			if (!closed) stream.resume();
		},
		cancel() {
			closed = true;
			stream.destroy();
		}
	});
}

export async function getFileStat(relativePath: string) {
	const absPath = resolveDiskPath(relativePath);
	return fsp.stat(absPath);
}
