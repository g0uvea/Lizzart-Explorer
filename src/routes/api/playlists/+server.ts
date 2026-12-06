import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import type { RowDataPacket } from 'mysql2/promise';
import crypto from 'node:crypto';
import { getPool } from '$lib/server/db';
import { getWorkspaceMembership, workspaceRoleToEffectivePermission } from '$lib/server/workspaces';
import { getFileCategory } from '$lib/utils';
import type { AudioPlaylistSummary } from '$lib/types';

function toIso(val: unknown): string {
	if (val instanceof Date) return val.toISOString();
	return val ? String(val) : new Date().toISOString();
}

export const GET: RequestHandler = async ({ locals, url }) => {
	if (!locals.user) return json({ error: 'Não autenticado.' }, { status: 401 });

	const workspaceId = url.searchParams.get('workspaceId') || '';
	if (!workspaceId) {
		return json({ playlists: [], currentPermission: 'viewer', noWorkspace: true });
	}

	const membership = await getWorkspaceMembership(locals.user.id, workspaceId);
	if (!membership) {
		return json({ error: 'Você não está conectado a esta workspace.' }, { status: 403 });
	}

	const db = getPool();
	const currentPermission = workspaceRoleToEffectivePermission(membership.role);

	const [rows] = await db.query<RowDataPacket[]>(
		`SELECT
			p.*,
			CONCAT(COALESCE(u.first_name, ''), ' ', COALESCE(u.last_name, '')) AS created_by_name,
			(SELECT COUNT(*) FROM audio_playlist_items pi
				INNER JOIN storage_nodes sn ON sn.id = pi.node_id AND sn.is_trashed = 0
				WHERE pi.playlist_id = p.id) AS track_count,
			(SELECT COALESCE(SUM(sn.size_bytes), 0) FROM audio_playlist_items pi
				INNER JOIN storage_nodes sn ON sn.id = pi.node_id AND sn.is_trashed = 0
				WHERE pi.playlist_id = p.id) AS total_size_bytes
		 FROM audio_playlists p
		 LEFT JOIN users u ON u.id = p.created_by
		 WHERE p.workspace_id = ?
		 ORDER BY p.updated_at DESC, p.created_at DESC`,
		[workspaceId]
	);

	const playlists: AudioPlaylistSummary[] = rows.map((r) => ({
		id: String(r.id),
		workspace_id: String(r.workspace_id),
		created_by: r.created_by ? String(r.created_by) : null,
		created_by_name: r.created_by_name ? String(r.created_by_name).trim() || undefined : undefined,
		name: String(r.name),
		description: r.description ? String(r.description) : null,
		track_count: Number(r.track_count ?? 0),
		total_size_bytes: Number(r.total_size_bytes ?? 0),
		created_at: toIso(r.created_at),
		updated_at: toIso(r.updated_at)
	}));

	return json({ playlists, currentPermission });
};

export const POST: RequestHandler = async ({ locals, request }) => {
	if (!locals.user) return json({ error: 'Não autenticado.' }, { status: 401 });

	const body = await request.json().catch(() => null);
	if (!body) return json({ error: 'Dados inválidos.' }, { status: 400 });

	const workspaceId = String(body.workspaceId || '').trim();
	const name = String(body.name || '').trim().slice(0, 160);
	const description =
		typeof body.description === 'string' && body.description.trim()
			? body.description.trim().slice(0, 500)
			: null;
	const initialNodeIds: string[] = Array.isArray(body.initialNodeIds)
		? Array.from(new Set(body.initialNodeIds.map((x: unknown) => String(x)).filter(Boolean)))
		: [];

	if (!workspaceId) return json({ error: 'Workspace não informada.' }, { status: 400 });
	if (!name) return json({ error: 'Informe um nome para a playlist.' }, { status: 400 });

	const membership = await getWorkspaceMembership(locals.user.id, workspaceId);
	if (!membership) {
		return json({ error: 'Você não está conectado a esta workspace.' }, { status: 403 });
	}
	const perm = workspaceRoleToEffectivePermission(membership.role);
	if (perm !== 'owner' && perm !== 'editor') {
		return json({ error: 'Sem permissão para criar playlists nesta workspace.' }, { status: 403 });
	}

	const db = getPool();
	const playlistId = crypto.randomUUID();

	await db.query(
		`INSERT INTO audio_playlists (id, workspace_id, created_by, name, description)
		 VALUES (?, ?, ?, ?, ?)`,
		[playlistId, workspaceId, locals.user.id, name, description]
	);

	let validCount = 0;
	let totalSizeBytes = 0;
	if (initialNodeIds.length > 0) {
		const placeholders = initialNodeIds.map(() => '?').join(',');
		const [nodeRows] = await db.query<RowDataPacket[]>(
			`SELECT id, name, mime_type, size_bytes
			 FROM storage_nodes
			 WHERE workspace_id = ? AND type = 'file' AND is_trashed = 0 AND is_note = 0 AND id IN (${placeholders})`,
			[workspaceId, ...initialNodeIds]
		);
		let pos = 0;
		for (const row of nodeRows) {
			const cat = getFileCategory(
				'file',
				row.mime_type ? String(row.mime_type) : null,
				String(row.name)
			);
			if (cat === 'audio') {
				await db.query(
					`INSERT IGNORE INTO audio_playlist_items (playlist_id, node_id, position, added_by)
					 VALUES (?, ?, ?, ?)`,
					[playlistId, String(row.id), pos++, locals.user.id]
				);
				validCount++;
				totalSizeBytes += Number(row.size_bytes ?? 0);
			}
		}
	}

	const nowIso = new Date().toISOString();
	const playlist: AudioPlaylistSummary = {
		id: playlistId,
		workspace_id: workspaceId,
		created_by: locals.user.id,
		name,
		description,
		track_count: validCount,
		total_size_bytes: totalSizeBytes,
		created_at: nowIso,
		updated_at: nowIso
	};

	return json({ playlist }, { status: 201 });
};
