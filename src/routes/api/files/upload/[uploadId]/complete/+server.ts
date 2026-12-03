import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import type { RowDataPacket } from 'mysql2/promise';
import crypto from 'node:crypto';
import { getPool } from '$lib/server/db';
import { finalizeChunkTempFile, removeTempFile } from '$lib/server/storage';
import { recalculateWorkspaceUsedBytes } from '$lib/server/workspaces';
import { logAudit } from '$lib/server/auth';

export const POST: RequestHandler = async ({ locals, params, getClientAddress }) => {
	if (!locals.user) return json({ error: 'Não autenticado.' }, { status: 401 });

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

	const nodeId = crypto.randomUUID();
	const conn = await db.getConnection();
	try {
		await conn.beginTransaction();
		await conn.query(
			`INSERT INTO storage_nodes (id, workspace_id, created_by, parent_id, type, name, mime_type, size_bytes, disk_path, sha256)
			 VALUES (?, ?, ?, ?, 'file', ?, ?, ?, ?, ?)`,
			[
				nodeId,
				workspaceId,
				locals.user.id,
				parentId,
				fileName,
				mimeType,
				finalized.sizeBytes,
				finalized.diskPath,
				finalized.sha256
			]
		);

		await conn.query(
			"UPDATE upload_sessions SET status = 'completed', uploaded_bytes = ? WHERE id = ?",
			[finalized.sizeBytes, session.id]
		);
		await conn.commit();
	} catch (err) {
		await conn.rollback().catch(() => {});
		await removeTempFile(finalized.diskPath);
		throw err;
	} finally {
		conn.release();
	}

	const usedBytes = await recalculateWorkspaceUsedBytes(workspaceId);

	await logAudit({
		userId: locals.user.id,
		action: 'file.upload',
		targetType: 'file',
		targetId: nodeId,
		details: `Upload retomável concluído: ${fileName} (${finalized.sizeBytes} bytes)`,
		ipAddress: getClientAddress()
	});

	return json(
		{
			file: {
				id: nodeId,
				workspace_id: workspaceId,
				created_by: locals.user.id,
				parent_id: parentId,
				type: 'file',
				name: fileName,
				mime_type: mimeType,
				size_bytes: finalized.sizeBytes,
				sha256: finalized.sha256,
				is_starred: false,
				is_trashed: false,
				trashed_at: null,
				created_at: new Date().toISOString(),
				updated_at: new Date().toISOString()
			},
			used_bytes: usedBytes
		},
		{ status: 201 }
	);
};
