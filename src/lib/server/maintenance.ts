import fsp from 'node:fs/promises';
import path from 'node:path';
import type { RowDataPacket } from 'mysql2/promise';
import { getPool } from '$lib/server/db';
import {
	ensureStorageDir,
	getDiskFreeBytes,
	getStorageRoot,
	removeTempFile,
	resolveDiskPath
} from '$lib/server/storage';

export interface MaintenanceReport {
	ranAt: string;
	removedSessions: number;
	removedChunks: number;
	removedOrphanBlobs: number;
	removedOrphanThumbs: number;
	freedBytes: number;
	missingBlobsCount: number;
	diskFreeBytes: number | null;
}

let lastReport: MaintenanceReport | null = null;
let maintenanceRunning: Promise<MaintenanceReport> | null = null;
let schedulerStarted = false;

export function getLastMaintenanceReport(): MaintenanceReport | null {
	return lastReport;
}

async function listFilesRecursive(dirAbs: string): Promise<string[]> {
	const results: string[] = [];
	try {
		const entries = await fsp.readdir(dirAbs, { withFileTypes: true });
		for (const entry of entries) {
			const full = path.join(dirAbs, entry.name);
			if (entry.isDirectory()) {
				results.push(...(await listFilesRecursive(full)));
			} else if (entry.isFile()) {
				results.push(full);
			}
		}
	} catch {
		// directory may not exist yet
	}
	return results;
}

export async function runStorageMaintenance(options?: {
	aggressive?: boolean;
}): Promise<MaintenanceReport> {
	if (maintenanceRunning) return maintenanceRunning;

	maintenanceRunning = (async () => {
		await ensureStorageDir();
		const db = getPool();
		const rootAbs = path.resolve(getStorageRoot());
		const minAgeMs = options?.aggressive ? 60 * 60 * 1000 : 24 * 60 * 60 * 1000;
		const cutoffMs = Date.now() - minAgeMs;

		let removedSessions = 0;
		let removedChunks = 0;
		let removedOrphanBlobs = 0;
		let removedOrphanThumbs = 0;
		let freedBytes = 0;

		// 1. Clean abandoned upload sessions (> 7 days inactive) & their temp .part files
		const [expiredSessions] = await db.query<RowDataPacket[]>(
			`SELECT id, temp_path FROM upload_sessions
			 WHERE status = 'uploading' AND updated_at < DATE_SUB(NOW(), INTERVAL 7 DAY)`
		);
		for (const s of expiredSessions) {
			const tempPath = s.temp_path ? String(s.temp_path) : null;
			if (tempPath) {
				try {
					const st = await fsp.stat(resolveDiskPath(tempPath));
					freedBytes += st.size;
				} catch {
					// ignore missing
				}
				await removeTempFile(tempPath);
			}
			await db.query("UPDATE upload_sessions SET status = 'aborted' WHERE id = ?", [s.id]);
			removedSessions++;
		}

		// 2. Clean orphan .part files in chunks/ with no active uploading session
		const [activeSessions] = await db.query<RowDataPacket[]>(
			"SELECT temp_path FROM upload_sessions WHERE status = 'uploading'"
		);
		const activeTempPaths = new Set(
			activeSessions.map((r) => String(r.temp_path || '').replace(/\\/g, '/'))
		);
		const chunkFiles = await listFilesRecursive(path.join(rootAbs, 'chunks'));
		for (const abs of chunkFiles) {
			const rel = path.relative(rootAbs, abs).replace(/\\/g, '/');
			if (activeTempPaths.has(rel)) continue;
			try {
				const st = await fsp.stat(abs);
				if (st.mtimeMs < cutoffMs) {
					await fsp.unlink(abs);
					freedBytes += st.size;
					removedChunks++;
				}
			} catch {
				// ignore
			}
		}

		// 3. Load all referenced node IDs & disk_paths from DB
		const [nodeRows] = await db.query<RowDataPacket[]>(
			'SELECT id, disk_path FROM storage_nodes WHERE disk_path IS NOT NULL'
		);
		const validDiskPaths = new Set<string>();
		const validNodeIds = new Set<string>();
		let missingBlobsCount = 0;

		for (const row of nodeRows) {
			validNodeIds.add(String(row.id));
			const rel = String(row.disk_path).replace(/\\/g, '/');
			validDiskPaths.add(rel);
			try {
				await fsp.access(resolveDiskPath(rel));
			} catch {
				missingBlobsCount++;
			}
		}

		// 4. Clean orphan blobs not referenced by any storage_nodes row (legacy blobs/ + workspaces/)
		const blobFiles = [
			...(await listFilesRecursive(path.join(rootAbs, 'blobs'))),
			...(await listFilesRecursive(path.join(rootAbs, 'workspaces')))
		];
		for (const abs of blobFiles) {
			const rel = path.relative(rootAbs, abs).replace(/\\/g, '/');
			if (validDiskPaths.has(rel)) continue;
			try {
				const st = await fsp.stat(abs);
				if (st.mtimeMs < cutoffMs) {
					await fsp.unlink(abs);
					freedBytes += st.size;
					removedOrphanBlobs++;
				}
			} catch {
				// ignore
			}
		}

		// 5. Clean orphan thumbnails & transcodes + stale .tmp.* files
		const thumbFiles = [
			...(await listFilesRecursive(path.join(rootAbs, 'thumbs'))),
			...(await listFilesRecursive(path.join(rootAbs, 'transcodes')))
		];
		for (const abs of thumbFiles) {
			const name = path.basename(abs);
			const nodeIdPrefix = name.slice(0, 36);
			const isTmp = name.includes('.tmp.');
			const isValidNode = validNodeIds.has(nodeIdPrefix);
			if (isValidNode && !isTmp) continue;
			try {
				const st = await fsp.stat(abs);
				if ((isTmp && st.mtimeMs < Date.now() - 60 * 60 * 1000) || (!isValidNode && st.mtimeMs < cutoffMs)) {
					await fsp.unlink(abs);
					freedBytes += st.size;
					removedOrphanThumbs++;
				}
			} catch {
				// ignore
			}
		}

		const diskFreeBytes = await getDiskFreeBytes();
		const report: MaintenanceReport = {
			ranAt: new Date().toISOString(),
			removedSessions,
			removedChunks,
			removedOrphanBlobs,
			removedOrphanThumbs,
			freedBytes,
			missingBlobsCount,
			diskFreeBytes
		};
		lastReport = report;
		return report;
	})().finally(() => {
		maintenanceRunning = null;
	});

	return maintenanceRunning;
}

export function ensureMaintenanceSchedulerStarted(): void {
	if (schedulerStarted) return;
	schedulerStarted = true;

	// Run initial cleanup 45s after boot, then every 6 hours
	setTimeout(() => {
		runStorageMaintenance().catch(() => {});
		setInterval(() => {
			runStorageMaintenance().catch(() => {});
		}, 6 * 60 * 60 * 1000).unref?.();
	}, 45_000).unref?.();
}
