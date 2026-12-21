import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import type { RowDataPacket } from 'mysql2/promise';
import crypto from 'node:crypto';
import { getPool } from '$lib/server/db';
import {
	deleteDiskBlobIfUnreferenced,
	finalizeChunkTempFile,
	removeTempFile
} from '$lib/server/storage';
import { recalculateWorkspaceUsedBytes } from '$lib/server/workspaces';
import { logAudit } from '$lib/server/auth';

type UploadConflictMode = 'keep' | 'overwrite' | 'copy';

function resolveUniqueCopyName(baseName: string, existingLower: Set<string>): string {
	if (!existingLower.has(baseName.toLowerCase())) {
		return baseName;
	}
	const dotIndex = baseName.lastIndexOf('.');
	const hasExt = dotIndex > 0;
	const origStem = hasExt ? baseName.slice(0, dotIndex) : baseName;
	const ext = hasExt ? baseName.slice(dotIndex) : '';

	for (let counter = 1; counter < 10_000; counter++) {
		const suffix = counter === 1 ? ' (cópia)' : ` (cópia ${counter})`;
		const maxStemLen = Math.max(1, 240 - suffix.length - ext.length);
		const stem = origStem.length > maxStemLen ? origStem.slice(0, maxStemLen) : origStem;
		const candidate = `${stem}${suffix}${ext}`;
		if (!existingLower.has(candidate.toLowerCase())) {
			return candidate;
		}
	}

	const fallbackSuffix = ` (cópia ${Date.now()})`;
	const maxStemLen = Math.max(1, 240 - fallbackSuffix.length - ext.length);
	return `${origStem.slice(0, maxStemLen)}${fallbackSuffix}${ext}`;
}

export const POST: RequestHandler = async ({ locals, params, request, getClientAddress }) => {
	if (!locals.user) return json({ error: 'Não autenticado.' }, { status: 401 });

	const body = await request.json().catch(() => ({}));
	const conflictMode: UploadConflictMode =
		body?.conflictMode === 'overwrite' || body?.conflictMode === 'copy'
			? body.conflictMode
			: 'keep';

	const db = getPool();
	const [rows] = await db.query<RowDataPacket[]>(
		`SELECT * FROM upload_sessions WHERE id = ? AND user_id = ? LIMIT 1`,
		[params.uploadId, locals.user.id]
	);

	if (rows.length === 0) {
		return json({ error: 'Sessão de upload não encontrada.' }, { status: 404 });
	}

	const session = rows[0];
	const workspaceId = String(session.workspace_id);
	const parentId = session.parent_id ? String(session.parent_id) : null;
	const fileName = String(session.file_name);
	const mimeType = String(session.mime_type || 'application/octet-stream');

	// Idempotent retry: if a network drop happened right after commit, return the already-created node
	if (session.status === 'completed') {
		const [existingNodes] = await db.query<RowDataPacket[]>(
			`SELECT id, workspace_id, created_by, parent_id, type, name, mime_type, size_bytes, sha256, is_starred, is_trashed, trashed_at, created_at, updated_at
			 FROM storage_nodes
			 WHERE workspace_id = ? AND created_by = ? AND name = ? AND size_bytes = ?
			   AND ((? IS NULL AND parent_id IS NULL) OR parent_id = ?) AND is_trashed = 0
			 ORDER BY created_at DESC LIMIT 1`,
			[workspaceId, locals.user.id, fileName, Number(session.total_bytes), parentId, parentId]
		);
		const usedBytes = await recalculateWorkspaceUsedBytes(workspaceId);
		if (existingNodes.length > 0) {
			const n = existingNodes[0];
			return json({
				file: {
					id: String(n.id),
					workspace_id: String(n.workspace_id),
					created_by: n.created_by ? String(n.created_by) : null,
					parent_id: n.parent_id ? String(n.parent_id) : null,
					type: 'file',
					name: String(n.name),
					mime_type: String(n.mime_type || mimeType),
					size_bytes: Number(n.size_bytes),
					sha256: n.sha256 ? String(n.sha256) : null,
					is_starred: Boolean(n.is_starred),
					is_trashed: Boolean(n.is_trashed),
					trashed_at: n.trashed_at ? String(n.trashed_at) : null,
					created_at: n.created_at instanceof Date ? n.created_at.toISOString() : String(n.created_at),
					updated_at: n.updated_at instanceof Date ? n.updated_at.toISOString() : String(n.updated_at)
				},
				used_bytes: usedBytes
			});
		}
		return json({ error: 'Sessão de upload já finalizada.' }, { status: 409 });
	}

	if (session.status !== 'uploading') {
		return json({ error: 'Sessão de upload cancelada ou inválida.' }, { status: 409 });
	}

	const totalBytes = Number(session.total_bytes);
	const confirmedBytes = Number(session.uploaded_bytes);

	if (confirmedBytes !== totalBytes) {
		return json(
			{
				error: `Upload incompleto (${confirmedBytes} de ${totalBytes} bytes confirmados). Retome o envio.`
			},
			{ status: 409 }
		);
	}

	let finalized;
	try {
		finalized = await finalizeChunkTempFile(String(session.temp_path), {
			workspaceId,
			fileName
		});
	} catch {
		return json({ error: 'Arquivo parcial não encontrado para finalização.' }, { status: 400 });
	}

	if (finalized.sizeBytes !== totalBytes) {
		await removeTempFile(finalized.diskPath);
		return json(
			{
				error: `Tamanho final divergente (${finalized.sizeBytes} de ${totalBytes} bytes). Retome o envio.`
			},
			{ status: 409 }
		);
	}

	let finalNodeId: string = crypto.randomUUID();
	let finalName = fileName;
	let overwritten = false;
	let preservedIsStarred = false;
	let preservedCreatedAt = new Date().toISOString();
	const oldDiskPaths: string[] = [];

	const conn = await db.getConnection();
	try {
		await conn.beginTransaction();

		if (conflictMode === 'overwrite') {
			const [matching] = await conn.query<RowDataPacket[]>(
				`SELECT id, disk_path, is_starred, created_at
				 FROM storage_nodes
				 WHERE workspace_id = ?
				   AND ((? IS NULL AND parent_id IS NULL) OR parent_id = ?)
				   AND type = 'file'
				   AND is_trashed = 0
				   AND is_note = 0
				   AND name = ?
				 ORDER BY updated_at DESC, created_at DESC
				 FOR UPDATE`,
				[workspaceId, parentId, parentId, fileName]
			);

			if (matching.length > 0) {
				const primary = matching[0];
				finalNodeId = String(primary.id);
				preservedIsStarred = Boolean(primary.is_starred);
				preservedCreatedAt =
					primary.created_at instanceof Date
						? primary.created_at.toISOString()
						: String(primary.created_at);
				overwritten = true;

				await conn.query(
					`UPDATE storage_nodes
					 SET created_by = ?, mime_type = ?, size_bytes = ?, disk_path = ?, sha256 = ?, updated_at = NOW()
					 WHERE id = ?`,
					[
						locals.user.id,
						mimeType,
						finalized.sizeBytes,
						finalized.diskPath,
						finalized.sha256,
						finalNodeId
					]
				);

				if (matching.length > 1) {
					const extraIds = matching.slice(1).map((r) => String(r.id));
					const placeholders = extraIds.map(() => '?').join(',');
					await conn.query(`DELETE FROM storage_nodes WHERE id IN (${placeholders})`, extraIds);
				}

				for (const row of matching) {
					const oldPath = row.disk_path ? String(row.disk_path) : null;
					if (oldPath && oldPath !== finalized.diskPath) {
						oldDiskPaths.push(oldPath);
					}
				}

				await conn.query(
					"UPDATE upload_sessions SET status = 'completed', uploaded_bytes = ? WHERE id = ?",
					[finalized.sizeBytes, session.id]
				);
			}
		}

		if (!overwritten) {
			if (conflictMode === 'copy') {
				const [existingRows] = await conn.query<RowDataPacket[]>(
					`SELECT name
					 FROM storage_nodes
					 WHERE workspace_id = ?
					   AND ((? IS NULL AND parent_id IS NULL) OR parent_id = ?)
					   AND type = 'file'
					   AND is_trashed = 0
					   AND is_note = 0
					 FOR UPDATE`,
					[workspaceId, parentId, parentId]
				);
				const existingLower = new Set(existingRows.map((r) => String(r.name).toLowerCase()));
				finalName = resolveUniqueCopyName(fileName, existingLower);
			}

			await conn.query(
				`INSERT INTO storage_nodes (id, workspace_id, created_by, parent_id, type, name, mime_type, size_bytes, disk_path, sha256)
				 VALUES (?, ?, ?, ?, 'file', ?, ?, ?, ?, ?)`,
				[
					finalNodeId,
					workspaceId,
					locals.user.id,
					parentId,
					finalName,
					mimeType,
					finalized.sizeBytes,
					finalized.diskPath,
					finalized.sha256
				]
			);

			await conn.query(
				"UPDATE upload_sessions SET status = 'completed', file_name = ?, uploaded_bytes = ? WHERE id = ?",
				[finalName, finalized.sizeBytes, session.id]
			);
		}

		await conn.commit();
	} catch (err) {
		await conn.rollback().catch(() => {});
		await removeTempFile(finalized.diskPath);
		throw err;
	} finally {
		conn.release();
	}

	for (const oldPath of oldDiskPaths) {
		await deleteDiskBlobIfUnreferenced(oldPath);
	}

	const usedBytes = await recalculateWorkspaceUsedBytes(workspaceId);

	await logAudit({
		userId: locals.user.id,
		action: overwritten ? 'file.overwrite' : 'file.upload',
		targetType: 'file',
		targetId: finalNodeId,
		details: overwritten
			? `Arquivo sobrescrito via upload retomável: ${finalName} (${finalized.sizeBytes} bytes)`
			: `Upload retomável concluído: ${finalName} (${finalized.sizeBytes} bytes)`,
		ipAddress: getClientAddress()
	});

	const nowIso = new Date().toISOString();
	return json(
		{
			file: {
				id: finalNodeId,
				workspace_id: workspaceId,
				created_by: locals.user.id,
				parent_id: parentId,
				type: 'file',
				name: finalName,
				mime_type: mimeType,
				size_bytes: finalized.sizeBytes,
				sha256: finalized.sha256,
				is_starred: overwritten ? preservedIsStarred : false,
				is_trashed: false,
				trashed_at: null,
				created_at: overwritten ? preservedCreatedAt : nowIso,
				updated_at: nowIso
			},
			overwritten,
			used_bytes: usedBytes
		},
		{ status: overwritten ? 200 : 201 }
	);
};
