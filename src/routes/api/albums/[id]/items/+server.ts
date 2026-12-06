import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import type { RowDataPacket } from 'mysql2/promise';
import { getPool } from '$lib/server/db';
import { getWorkspaceMembership, workspaceRoleToEffectivePermission } from '$lib/server/workspaces';
import { getFileCategory } from '$lib/utils';

export const POST: RequestHandler = async ({ locals, params, request }) => {
	if (!locals.user) return json({ error: 'Não autenticado.' }, { status: 401 });

	const db = getPool();
	const [albumRows] = await db.query<RowDataPacket[]>(
		'SELECT id, workspace_id, cover_node_id FROM memory_albums WHERE id = ? LIMIT 1',
		[params.id]
	);
	if (albumRows.length === 0) {
		return json({ error: 'Álbum não encontrado.' }, { status: 404 });
	}

	const album = albumRows[0];
	const workspaceId = String(album.workspace_id);
	const membership = await getWorkspaceMembership(locals.user.id, workspaceId);
	if (!membership) {
		return json({ error: 'Sem acesso a esta workspace.' }, { status: 403 });
	}
	const perm = workspaceRoleToEffectivePermission(membership.role);
	if (perm !== 'owner' && perm !== 'editor') {
		return json({ error: 'Sem permissão para adicionar itens a este álbum.' }, { status: 403 });
	}

	const body = await request.json().catch(() => null);
	const nodeIds: string[] = Array.isArray(body?.nodeIds)
		? Array.from(new Set(body.nodeIds.map((x: unknown) => String(x)).filter(Boolean)))
		: [];
	if (nodeIds.length === 0) {
		return json({ error: 'Selecione ao menos uma foto ou vídeo.' }, { status: 400 });
	}

	const placeholders = nodeIds.map(() => '?').join(',');
	const [rows] = await db.query<RowDataPacket[]>(
		`SELECT id, name, mime_type
		 FROM storage_nodes
		 WHERE workspace_id = ? AND type = 'file' AND is_trashed = 0 AND is_note = 0 AND id IN (${placeholders})`,
		[workspaceId, ...nodeIds]
	);

	const validItems: Array<{ id: string; isPhoto: boolean }> = [];
	for (const r of rows) {
		const cat = getFileCategory('file', r.mime_type ? String(r.mime_type) : null, String(r.name));
		if (cat === 'image' || cat === 'video') {
			validItems.push({ id: String(r.id), isPhoto: cat === 'image' });
		}
	}

	if (validItems.length === 0) {
		return json({ error: 'Apenas fotos e vídeos podem ser adicionados ao álbum.' }, { status: 400 });
	}

	let addedCount = 0;
	for (const item of validItems) {
		const [res] = await db.query(
			`INSERT IGNORE INTO memory_album_items (album_id, node_id, added_by) VALUES (?, ?, ?)`,
			[params.id, item.id, locals.user.id]
		);
		if ((res as { affectedRows?: number }).affectedRows) {
			addedCount++;
		}
	}

	// Auto-assign a cover photo (or video fallback) if the album has no cover yet
	if (!album.cover_node_id) {
		const preferredCover = validItems.find((i) => i.isPhoto) ?? validItems[0];
		await db.query(
			'UPDATE memory_albums SET cover_node_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
			[preferredCover.id, params.id]
		);
	} else {
		await db.query('UPDATE memory_albums SET updated_at = CURRENT_TIMESTAMP WHERE id = ?', [
			params.id
		]);
	}

	return json({ ok: true, addedCount, validCount: validItems.length });
};

export const DELETE: RequestHandler = async ({ locals, params, request }) => {
	if (!locals.user) return json({ error: 'Não autenticado.' }, { status: 401 });

	const db = getPool();
	const [albumRows] = await db.query<RowDataPacket[]>(
		'SELECT id, workspace_id, cover_node_id FROM memory_albums WHERE id = ? LIMIT 1',
		[params.id]
	);
	if (albumRows.length === 0) {
		return json({ error: 'Álbum não encontrado.' }, { status: 404 });
	}

	const album = albumRows[0];
	const membership = await getWorkspaceMembership(locals.user.id, String(album.workspace_id));
	if (!membership) {
		return json({ error: 'Sem acesso a esta workspace.' }, { status: 403 });
	}
	const perm = workspaceRoleToEffectivePermission(membership.role);
	if (perm !== 'owner' && perm !== 'editor') {
		return json({ error: 'Sem permissão para remover itens deste álbum.' }, { status: 403 });
	}

	const body = await request.json().catch(() => null);
	const nodeIds: string[] = Array.isArray(body?.nodeIds)
		? Array.from(new Set(body.nodeIds.map((x: unknown) => String(x)).filter(Boolean)))
		: [];
	if (nodeIds.length === 0) {
		return json({ error: 'Nenhum item informado.' }, { status: 400 });
	}

	const placeholders = nodeIds.map(() => '?').join(',');
	await db.query(
		`DELETE FROM memory_album_items WHERE album_id = ? AND node_id IN (${placeholders})`,
		[params.id, ...nodeIds]
	);

	// If the removed item was the cover, promote another remaining photo (or null)
	if (album.cover_node_id && nodeIds.includes(String(album.cover_node_id))) {
		const [nextRows] = await db.query<RowDataPacket[]>(
			`SELECT sn.id, sn.name, sn.mime_type
			 FROM memory_album_items ai
			 INNER JOIN storage_nodes sn ON sn.id = ai.node_id AND sn.is_trashed = 0
			 WHERE ai.album_id = ?
			 ORDER BY ai.added_at DESC
			 LIMIT 30`,
			[params.id]
		);
		const nextPhoto = nextRows.find(
			(r) => getFileCategory('file', r.mime_type ? String(r.mime_type) : null, String(r.name)) === 'image'
		);
		const nextCoverId = nextPhoto ? String(nextPhoto.id) : nextRows[0] ? String(nextRows[0].id) : null;
		await db.query(
			'UPDATE memory_albums SET cover_node_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
			[nextCoverId, params.id]
		);
	} else {
		await db.query('UPDATE memory_albums SET updated_at = CURRENT_TIMESTAMP WHERE id = ?', [
			params.id
		]);
	}

	return json({ ok: true });
};
