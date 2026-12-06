import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import type { RowDataPacket } from 'mysql2/promise';
import { getPool } from '$lib/server/db';
import { getWorkspaceMembership, workspaceRoleToEffectivePermission } from '$lib/server/workspaces';
import { getFileCategory } from '$lib/utils';
import type { MemoryAlbumSummary, StorageNode } from '$lib/types';

function toIso(val: unknown): string {
	if (val instanceof Date) return val.toISOString();
	return val ? String(val) : new Date().toISOString();
}

export const GET: RequestHandler = async ({ locals, params }) => {
	if (!locals.user) return json({ error: 'Não autenticado.' }, { status: 401 });

	const db = getPool();
	const [albumRows] = await db.query<RowDataPacket[]>(
		`SELECT a.*, CONCAT(COALESCE(u.first_name, ''), ' ', COALESCE(u.last_name, '')) AS created_by_name
		 FROM memory_albums a
		 LEFT JOIN users u ON u.id = a.created_by
		 WHERE a.id = ?
		 LIMIT 1`,
		[params.id]
	);

	if (albumRows.length === 0) {
		return json({ error: 'Álbum não encontrado.' }, { status: 404 });
	}

	const a = albumRows[0];
	const workspaceId = String(a.workspace_id);
	const membership = await getWorkspaceMembership(locals.user.id, workspaceId);
	if (!membership) {
		return json({ error: 'Você não tem acesso a esta workspace.' }, { status: 403 });
	}
	const currentPermission = workspaceRoleToEffectivePermission(membership.role);

	const [itemRows] = await db.query<RowDataPacket[]>(
		`SELECT n.*,
			CONCAT(COALESCE(u.first_name, ''), ' ', COALESCE(u.last_name, '')) AS created_by_name,
			u.username AS created_by_username,
			w.name AS workspace_name,
			(usn.node_id IS NOT NULL) AS user_is_starred,
			ai.added_at
		 FROM memory_album_items ai
		 INNER JOIN storage_nodes n ON n.id = ai.node_id
		 INNER JOIN workspaces w ON w.id = n.workspace_id
		 LEFT JOIN users u ON u.id = n.created_by
		 LEFT JOIN user_starred_nodes usn ON usn.node_id = n.id AND usn.user_id = ?
		 WHERE ai.album_id = ? AND n.is_trashed = 0 AND n.is_note = 0
		 ORDER BY n.updated_at DESC, ai.added_at DESC`,
		[locals.user.id, params.id]
	);

	const items: StorageNode[] = itemRows.map((row) => ({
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

	const photoItems = items.filter((n) => getFileCategory('file', n.mime_type, n.name) === 'image');
	const videoItems = items.filter((n) => getFileCategory('file', n.mime_type, n.name) === 'video');

	const explicitCover = a.cover_node_id ? items.find((n) => n.id === String(a.cover_node_id)) : null;
	const effectiveCover = explicitCover ?? photoItems[0] ?? videoItems[0] ?? null;

	const album: MemoryAlbumSummary = {
		id: String(a.id),
		workspace_id: workspaceId,
		created_by: a.created_by ? String(a.created_by) : null,
		created_by_name: a.created_by_name ? String(a.created_by_name).trim() || undefined : undefined,
		name: String(a.name),
		description: a.description ? String(a.description) : null,
		cover_node_id: effectiveCover?.id ?? null,
		cover_updated_at: effectiveCover?.updated_at ?? null,
		item_count: items.length,
		photo_count: photoItems.length,
		video_count: videoItems.length,
		created_at: toIso(a.created_at),
		updated_at: toIso(a.updated_at)
	};

	return json({ album, items, currentPermission });
};

export const PATCH: RequestHandler = async ({ locals, params, request }) => {
	if (!locals.user) return json({ error: 'Não autenticado.' }, { status: 401 });

	const db = getPool();
	const [albumRows] = await db.query<RowDataPacket[]>(
		'SELECT * FROM memory_albums WHERE id = ? LIMIT 1',
		[params.id]
	);
	if (albumRows.length === 0) {
		return json({ error: 'Álbum não encontrado.' }, { status: 404 });
	}

	const a = albumRows[0];
	const membership = await getWorkspaceMembership(locals.user.id, String(a.workspace_id));
	if (!membership) {
		return json({ error: 'Sem acesso a esta workspace.' }, { status: 403 });
	}
	const perm = workspaceRoleToEffectivePermission(membership.role);
	if (perm !== 'owner' && perm !== 'editor') {
		return json({ error: 'Sem permissão para editar este álbum.' }, { status: 403 });
	}

	const body = await request.json().catch(() => null);
	if (!body) return json({ error: 'Dados inválidos.' }, { status: 400 });

	const updates: string[] = [];
	const values: unknown[] = [];

	if (typeof body.name === 'string') {
		const cleanName = body.name.trim().slice(0, 160);
		if (!cleanName) return json({ error: 'O nome do álbum não pode ficar vazio.' }, { status: 400 });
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

	if (body.cover_node_id !== undefined) {
		if (body.cover_node_id === null || body.cover_node_id === '') {
			updates.push('cover_node_id = NULL');
		} else {
			const coverId = String(body.cover_node_id);
			const [checkRows] = await db.query<RowDataPacket[]>(
				`SELECT sn.id, sn.name, sn.mime_type
				 FROM memory_album_items ai
				 INNER JOIN storage_nodes sn ON sn.id = ai.node_id
				 WHERE ai.album_id = ? AND ai.node_id = ? AND sn.is_trashed = 0
				 LIMIT 1`,
				[params.id, coverId]
			);
			if (checkRows.length === 0) {
				return json(
					{ error: 'A capa deve ser uma foto ou vídeo presente dentro deste álbum.' },
					{ status: 400 }
				);
			}
			updates.push('cover_node_id = ?');
			values.push(coverId);
		}
	}

	if (updates.length > 0) {
		values.push(params.id);
		await db.query(
			`UPDATE memory_albums SET ${updates.join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
			values
		);
	}

	return json({ ok: true });
};

export const DELETE: RequestHandler = async ({ locals, params }) => {
	if (!locals.user) return json({ error: 'Não autenticado.' }, { status: 401 });

	const db = getPool();
	const [albumRows] = await db.query<RowDataPacket[]>(
		'SELECT workspace_id FROM memory_albums WHERE id = ? LIMIT 1',
		[params.id]
	);
	if (albumRows.length === 0) {
		return json({ error: 'Álbum não encontrado.' }, { status: 404 });
	}

	const membership = await getWorkspaceMembership(locals.user.id, String(albumRows[0].workspace_id));
	if (!membership) {
		return json({ error: 'Sem acesso a esta workspace.' }, { status: 403 });
	}
	const perm = workspaceRoleToEffectivePermission(membership.role);
	if (perm !== 'owner' && perm !== 'editor') {
		return json({ error: 'Sem permissão para excluir este álbum.' }, { status: 403 });
	}

	await db.query('DELETE FROM memory_albums WHERE id = ?', [params.id]);
	return json({ ok: true });
};
