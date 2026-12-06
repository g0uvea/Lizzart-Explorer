import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import type { RowDataPacket } from 'mysql2/promise';
import { getPool } from '$lib/server/db';
import { getWorkspaceMembership, workspaceRoleToEffectivePermission } from '$lib/server/workspaces';
import type { AudioPlaylistSummary, StorageNode } from '$lib/types';

function toIso(val: unknown): string {
	if (val instanceof Date) return val.toISOString();
	return val ? String(val) : new Date().toISOString();
}

export const GET: RequestHandler = async ({ locals, params }) => {
	if (!locals.user) return json({ error: 'Não autenticado.' }, { status: 401 });

	const db = getPool();
	const [rows] = await db.query<RowDataPacket[]>(
		`SELECT p.*, CONCAT(COALESCE(u.first_name, ''), ' ', COALESCE(u.last_name, '')) AS created_by_name
		 FROM audio_playlists p
		 LEFT JOIN users u ON u.id = p.created_by
		 WHERE p.id = ?
		 LIMIT 1`,
		[params.id]
	);
	if (rows.length === 0) {
		return json({ error: 'Playlist não encontrada.' }, { status: 404 });
	}

	const p = rows[0];
	const workspaceId = String(p.workspace_id);
	const membership = await getWorkspaceMembership(locals.user.id, workspaceId);
	if (!membership) {
		return json({ error: 'Sem acesso a esta workspace.' }, { status: 403 });
	}
	const currentPermission = workspaceRoleToEffectivePermission(membership.role);

	const [trackRows] = await db.query<RowDataPacket[]>(
		`SELECT n.*,
			CONCAT(COALESCE(u.first_name, ''), ' ', COALESCE(u.last_name, '')) AS created_by_name,
			u.username AS created_by_username,
			w.name AS workspace_name,
			(usn.node_id IS NOT NULL) AS user_is_starred
		 FROM audio_playlist_items pi
		 INNER JOIN storage_nodes n ON n.id = pi.node_id
		 INNER JOIN workspaces w ON w.id = n.workspace_id
		 LEFT JOIN users u ON u.id = n.created_by
		 LEFT JOIN user_starred_nodes usn ON usn.node_id = n.id AND usn.user_id = ?
		 WHERE pi.playlist_id = ? AND n.is_trashed = 0 AND n.is_note = 0
		 ORDER BY pi.position ASC, pi.added_at ASC`,
		[locals.user.id, params.id]
	);

	const tracks: StorageNode[] = trackRows.map((row) => ({
		id: String(row.id),
		workspace_id: String(row.workspace_id),
		workspace_name: row.workspace_name ? String(row.workspace_name) : undefined,
		created_by: row.created_by ? String(row.created_by) : null,
		created_by_name: row.created_by_name ? String(row.created_by_name).trim() || undefined : undefined,
		created_by_username: row.created_by_username ? String(row.created_by_username) : undefined,
		parent_id: row.parent_id ? String(row.parent_id) : null,
		type: 'file',
		name: String(row.name),
		mime_type: row.mime_type ? String(row.mime_type) : null,
		size_bytes: Number(row.size_bytes ?? 0),
		sha256: row.sha256 ? String(row.sha256) : null,
		is_starred: Boolean(row.user_is_starred),
		is_trashed: false,
		trashed_at: null,
		created_at: toIso(row.created_at),
		updated_at: toIso(row.updated_at),
		permission: currentPermission
	}));

	const playlist: AudioPlaylistSummary = {
		id: String(p.id),
		workspace_id: workspaceId,
		created_by: p.created_by ? String(p.created_by) : null,
		created_by_name: p.created_by_name ? String(p.created_by_name).trim() || undefined : undefined,
		name: String(p.name),
		description: p.description ? String(p.description) : null,
		track_count: tracks.length,
		total_size_bytes: tracks.reduce((sum, t) => sum + t.size_bytes, 0),
		created_at: toIso(p.created_at),
		updated_at: toIso(p.updated_at)
	};

	return json({ playlist, tracks, currentPermission });
};

export const PATCH: RequestHandler = async ({ locals, params, request }) => {
	if (!locals.user) return json({ error: 'Não autenticado.' }, { status: 401 });

	const db = getPool();
	const [rows] = await db.query<RowDataPacket[]>(
		'SELECT workspace_id FROM audio_playlists WHERE id = ? LIMIT 1',
		[params.id]
	);
	if (rows.length === 0) {
		return json({ error: 'Playlist não encontrada.' }, { status: 404 });
	}

	const membership = await getWorkspaceMembership(locals.user.id, String(rows[0].workspace_id));
	if (!membership) {
		return json({ error: 'Sem acesso a esta workspace.' }, { status: 403 });
	}
	const perm = workspaceRoleToEffectivePermission(membership.role);
	if (perm !== 'owner' && perm !== 'editor') {
		return json({ error: 'Sem permissão para editar esta playlist.' }, { status: 403 });
	}

	const body = await request.json().catch(() => null);
	if (!body) return json({ error: 'Dados inválidos.' }, { status: 400 });

	const updates: string[] = [];
	const values: unknown[] = [];

	if (typeof body.name === 'string') {
		const cleanName = body.name.trim().slice(0, 160);
		if (!cleanName) return json({ error: 'O nome da playlist não pode ficar vazio.' }, { status: 400 });
		updates.push('name = ?');
		values.push(cleanName);
	}
	if (body.description !== undefined) {
		const cleanDesc =
			typeof body.description === 'string' && body.description.trim()
				? body.description.trim().slice(0, 500)
				: null;
		updates.push('description = ?');
		values.push(cleanDesc);
	}

	if (updates.length > 0) {
		values.push(params.id);
		await db.query(
			`UPDATE audio_playlists SET ${updates.join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
			values
		);
	}

	return json({ ok: true });
};

export const DELETE: RequestHandler = async ({ locals, params }) => {
	if (!locals.user) return json({ error: 'Não autenticado.' }, { status: 401 });

	const db = getPool();
	const [rows] = await db.query<RowDataPacket[]>(
		'SELECT workspace_id FROM audio_playlists WHERE id = ? LIMIT 1',
		[params.id]
	);
	if (rows.length === 0) {
		return json({ error: 'Playlist não encontrada.' }, { status: 404 });
	}

	const membership = await getWorkspaceMembership(locals.user.id, String(rows[0].workspace_id));
	if (!membership) {
		return json({ error: 'Sem acesso a esta workspace.' }, { status: 403 });
	}
	const perm = workspaceRoleToEffectivePermission(membership.role);
	if (perm !== 'owner' && perm !== 'editor') {
		return json({ error: 'Sem permissão para excluir esta playlist.' }, { status: 403 });
	}

	await db.query('DELETE FROM audio_playlists WHERE id = ?', [params.id]);
	return json({ ok: true });
};
