import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import type { RowDataPacket } from 'mysql2/promise';
import { getPool } from '$lib/server/db';
import { getWorkspaceMembership, workspaceRoleToEffectivePermission } from '$lib/server/workspaces';
import { getFileCategory } from '$lib/utils';

export const POST: RequestHandler = async ({ locals, params, request }) => {
	if (!locals.user) return json({ error: 'Não autenticado.' }, { status: 401 });

	const db = getPool();
	const [pRows] = await db.query<RowDataPacket[]>(
		'SELECT workspace_id FROM audio_playlists WHERE id = ? LIMIT 1',
		[params.id]
	);
	if (pRows.length === 0) {
		return json({ error: 'Playlist não encontrada.' }, { status: 404 });
	}

	const workspaceId = String(pRows[0].workspace_id);
	const membership = await getWorkspaceMembership(locals.user.id, workspaceId);
	if (!membership) {
		return json({ error: 'Sem acesso a esta workspace.' }, { status: 403 });
	}
	const perm = workspaceRoleToEffectivePermission(membership.role);
	if (perm !== 'owner' && perm !== 'editor') {
		return json({ error: 'Sem permissão para editar esta playlist.' }, { status: 403 });
	}

	const body = await request.json().catch(() => null);
	const nodeIds: string[] = Array.isArray(body?.nodeIds)
		? Array.from(new Set(body.nodeIds.map((x: unknown) => String(x)).filter(Boolean)))
		: [];
	if (nodeIds.length === 0) {
		return json({ error: 'Selecione ao menos um áudio.' }, { status: 400 });
	}

	const placeholders = nodeIds.map(() => '?').join(',');
	const [nodeRows] = await db.query<RowDataPacket[]>(
		`SELECT id, name, mime_type
		 FROM storage_nodes
		 WHERE workspace_id = ? AND type = 'file' AND is_trashed = 0 AND is_note = 0 AND id IN (${placeholders})`,
		[workspaceId, ...nodeIds]
	);

	const validIds: string[] = [];
	for (const r of nodeRows) {
		const cat = getFileCategory('file', r.mime_type ? String(r.mime_type) : null, String(r.name));
		if (cat === 'audio') validIds.push(String(r.id));
	}

	if (validIds.length === 0) {
		return json({ error: 'Apenas arquivos de áudio podem ser adicionados à playlist.' }, { status: 400 });
	}

	const [maxPosRows] = await db.query<RowDataPacket[]>(
		'SELECT COALESCE(MAX(position), -1) AS max_pos FROM audio_playlist_items WHERE playlist_id = ?',
		[params.id]
	);
	let nextPos = Number(maxPosRows[0]?.max_pos ?? -1) + 1;

	let addedCount = 0;
	for (const nodeId of validIds) {
		const [res] = await db.query(
			`INSERT IGNORE INTO audio_playlist_items (playlist_id, node_id, position, added_by)
			 VALUES (?, ?, ?, ?)`,
			[params.id, nodeId, nextPos++, locals.user.id]
		);
		if ((res as { affectedRows?: number }).affectedRows) addedCount++;
	}

	await db.query('UPDATE audio_playlists SET updated_at = CURRENT_TIMESTAMP WHERE id = ?', [
		params.id
	]);

	return json({ ok: true, addedCount });
};

export const DELETE: RequestHandler = async ({ locals, params, request }) => {
	if (!locals.user) return json({ error: 'Não autenticado.' }, { status: 401 });

	const db = getPool();
	const [pRows] = await db.query<RowDataPacket[]>(
		'SELECT workspace_id FROM audio_playlists WHERE id = ? LIMIT 1',
		[params.id]
	);
	if (pRows.length === 0) {
		return json({ error: 'Playlist não encontrada.' }, { status: 404 });
	}

	const membership = await getWorkspaceMembership(locals.user.id, String(pRows[0].workspace_id));
	if (!membership) {
		return json({ error: 'Sem acesso a esta workspace.' }, { status: 403 });
	}
	const perm = workspaceRoleToEffectivePermission(membership.role);
	if (perm !== 'owner' && perm !== 'editor') {
		return json({ error: 'Sem permissão para editar esta playlist.' }, { status: 403 });
	}

	const body = await request.json().catch(() => null);
	const nodeIds: string[] = Array.isArray(body?.nodeIds)
		? Array.from(new Set(body.nodeIds.map((x: unknown) => String(x)).filter(Boolean)))
		: [];
	if (nodeIds.length === 0) {
		return json({ error: 'Nenhum áudio informado.' }, { status: 400 });
	}

	const placeholders = nodeIds.map(() => '?').join(',');
	await db.query(
		`DELETE FROM audio_playlist_items WHERE playlist_id = ? AND node_id IN (${placeholders})`,
		[params.id, ...nodeIds]
	);

	await db.query('UPDATE audio_playlists SET updated_at = CURRENT_TIMESTAMP WHERE id = ?', [
		params.id
	]);

	return json({ ok: true });
};
