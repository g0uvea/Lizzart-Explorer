import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import type { RowDataPacket } from 'mysql2/promise';
import crypto from 'node:crypto';
import { getPool } from '$lib/server/db';
import { getWorkspaceMembership, workspaceRoleToEffectivePermission } from '$lib/server/workspaces';
import { getFileCategory } from '$lib/utils';
import type { MemoryAlbumSummary } from '$lib/types';

const PHOTO_COND = `(LOWER(COALESCE(sn.mime_type, '')) LIKE 'image/%' OR LOWER(sn.name) REGEXP '\\\\.(png|jpe?g|jfif|webp|gif|svg|bmp|avif|heic|heif|tiff?)$')`;
const VIDEO_COND = `(LOWER(COALESCE(sn.mime_type, '')) LIKE 'video/%' OR LOWER(sn.name) REGEXP '\\\\.(mp4|webm|mkv|mov|avi|m4v|wmv|flv|3gp|mts|m2ts|ts|hevc)$')`;

function toIso(val: unknown): string {
	if (val instanceof Date) return val.toISOString();
	return val ? String(val) : new Date().toISOString();
}

export const GET: RequestHandler = async ({ locals, url }) => {
	if (!locals.user) return json({ error: 'Não autenticado.' }, { status: 401 });

	const workspaceId = url.searchParams.get('workspaceId') || '';
	if (!workspaceId) {
		return json({ albums: [], currentPermission: 'viewer', noWorkspace: true });
	}

	const membership = await getWorkspaceMembership(locals.user.id, workspaceId);
	if (!membership) {
		return json({ error: 'Você não está conectado a esta workspace.' }, { status: 403 });
	}

	const db = getPool();
	const currentPermission = workspaceRoleToEffectivePermission(membership.role);

	const [rows] = await db.query<RowDataPacket[]>(
		`SELECT
			a.*,
			CONCAT(COALESCE(u.first_name, ''), ' ', COALESCE(u.last_name, '')) AS created_by_name,
			(SELECT COUNT(*) FROM memory_album_items ai
				INNER JOIN storage_nodes sn ON sn.id = ai.node_id AND sn.is_trashed = 0
				WHERE ai.album_id = a.id) AS item_count,
			(SELECT COUNT(*) FROM memory_album_items ai
				INNER JOIN storage_nodes sn ON sn.id = ai.node_id AND sn.is_trashed = 0
				WHERE ai.album_id = a.id AND ${PHOTO_COND}) AS photo_count,
			(SELECT COUNT(*) FROM memory_album_items ai
				INNER JOIN storage_nodes sn ON sn.id = ai.node_id AND sn.is_trashed = 0
				WHERE ai.album_id = a.id AND ${VIDEO_COND}) AS video_count,
			COALESCE(
				(SELECT sn.id FROM storage_nodes sn
					INNER JOIN memory_album_items ai ON ai.node_id = sn.id AND ai.album_id = a.id
					WHERE sn.id = a.cover_node_id AND sn.is_trashed = 0
					LIMIT 1),
				(SELECT sn.id FROM memory_album_items ai
					INNER JOIN storage_nodes sn ON sn.id = ai.node_id AND sn.is_trashed = 0
					WHERE ai.album_id = a.id
					ORDER BY (${PHOTO_COND}) DESC, ai.added_at DESC
					LIMIT 1)
			) AS effective_cover_id,
			COALESCE(
				(SELECT sn.updated_at FROM storage_nodes sn
					INNER JOIN memory_album_items ai ON ai.node_id = sn.id AND ai.album_id = a.id
					WHERE sn.id = a.cover_node_id AND sn.is_trashed = 0
					LIMIT 1),
				(SELECT sn.updated_at FROM memory_album_items ai
					INNER JOIN storage_nodes sn ON sn.id = ai.node_id AND sn.is_trashed = 0
					WHERE ai.album_id = a.id
					ORDER BY (${PHOTO_COND}) DESC, ai.added_at DESC
					LIMIT 1)
			) AS effective_cover_updated_at
		 FROM memory_albums a
		 LEFT JOIN users u ON u.id = a.created_by
		 WHERE a.workspace_id = ?
		 ORDER BY a.updated_at DESC, a.created_at DESC`,
		[workspaceId]
	);

	const albums: MemoryAlbumSummary[] = rows.map((r) => ({
		id: String(r.id),
		workspace_id: String(r.workspace_id),
		created_by: r.created_by ? String(r.created_by) : null,
		created_by_name: r.created_by_name ? String(r.created_by_name).trim() || undefined : undefined,
		name: String(r.name),
		description: r.description ? String(r.description) : null,
		cover_node_id: r.effective_cover_id ? String(r.effective_cover_id) : null,
		cover_updated_at: r.effective_cover_updated_at ? toIso(r.effective_cover_updated_at) : null,
		item_count: Number(r.item_count ?? 0),
		photo_count: Number(r.photo_count ?? 0),
		video_count: Number(r.video_count ?? 0),
		created_at: toIso(r.created_at),
		updated_at: toIso(r.updated_at)
	}));

	return json({ albums, currentPermission, workspace: membership.workspace });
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
	if (!name) return json({ error: 'Informe um nome para o álbum.' }, { status: 400 });

	const membership = await getWorkspaceMembership(locals.user.id, workspaceId);
	if (!membership) {
		return json({ error: 'Você não está conectado a esta workspace.' }, { status: 403 });
	}
	const perm = workspaceRoleToEffectivePermission(membership.role);
	if (perm !== 'owner' && perm !== 'editor') {
		return json({ error: 'Sem permissão para criar álbuns nesta workspace.' }, { status: 403 });
	}

	const db = getPool();
	const albumId = crypto.randomUUID();

	// Validate optional initial photos/videos and pick first photo (or video) as cover
	let validMediaNodes: Array<{ id: string; isPhoto: boolean; updatedAt: string }> = [];
	if (initialNodeIds.length > 0) {
		const placeholders = initialNodeIds.map(() => '?').join(',');
		const [nodeRows] = await db.query<RowDataPacket[]>(
			`SELECT id, name, mime_type, updated_at
			 FROM storage_nodes
			 WHERE workspace_id = ? AND type = 'file' AND is_trashed = 0 AND is_note = 0 AND id IN (${placeholders})`,
			[workspaceId, ...initialNodeIds]
		);
		for (const row of nodeRows) {
			const cat = getFileCategory(
				'file',
				row.mime_type ? String(row.mime_type) : null,
				String(row.name)
			);
			if (cat === 'image' || cat === 'video') {
				validMediaNodes.push({
					id: String(row.id),
					isPhoto: cat === 'image',
					updatedAt: toIso(row.updated_at)
				});
			}
		}
	}

	const preferredCover =
		validMediaNodes.find((n) => n.isPhoto) ?? validMediaNodes[0] ?? null;

	await db.query(
		`INSERT INTO memory_albums (id, workspace_id, created_by, name, description, cover_node_id)
		 VALUES (?, ?, ?, ?, ?, ?)`,
		[albumId, workspaceId, locals.user.id, name, description, preferredCover?.id ?? null]
	);

	for (const item of validMediaNodes) {
		await db.query(
			`INSERT IGNORE INTO memory_album_items (album_id, node_id, added_by)
			 VALUES (?, ?, ?)`,
			[albumId, item.id, locals.user.id]
		);
	}

	const nowIso = new Date().toISOString();
	const album: MemoryAlbumSummary = {
		id: albumId,
		workspace_id: workspaceId,
		created_by: locals.user.id,
		name,
		description,
		cover_node_id: preferredCover?.id ?? null,
		cover_updated_at: preferredCover?.updatedAt ?? null,
		item_count: validMediaNodes.length,
		photo_count: validMediaNodes.filter((n) => n.isPhoto).length,
		video_count: validMediaNodes.filter((n) => !n.isPhoto).length,
		created_at: nowIso,
		updated_at: nowIso
	};

	return json({ album }, { status: 201 });
};
