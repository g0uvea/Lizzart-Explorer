import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import type { RowDataPacket } from 'mysql2/promise';
import { getPool } from '$lib/server/db';
import { getEffectivePermission } from '$lib/server/permissions';
import { getWorkspaceMembership } from '$lib/server/workspaces';
import { sanitizeFileName } from '$lib/server/storage';

interface IncomingCheckItem {
	parentId?: string | null;
	fileName?: string;
}

interface NormalizedCheckItem {
	index: number;
	parentId: string | null;
	fileName: string;
}

export interface UploadConflictItem {
	index: number;
	parentId: string | null;
	fileName: string;
	existingId: string | null;
	existingName: string;
	existingSizeBytes: number;
}

const NAME_CHUNK_SIZE = 500;

export const POST: RequestHandler = async ({ locals, request }) => {
	if (!locals.user) return json({ error: 'Não autenticado.' }, { status: 401 });

	const body = await request.json().catch(() => null);
	if (!body || !Array.isArray(body.items)) {
		return json({ error: 'Requisição inválida.' }, { status: 400 });
	}

	if (body.items.length === 0) {
		return json({ conflicts: [] });
	}

	const rawWorkspaceId =
		typeof body.workspaceId === 'string' && body.workspaceId.trim() && body.workspaceId !== 'null'
			? body.workspaceId.trim()
			: null;

	const groups = new Map<string, { parentId: string | null; items: NormalizedCheckItem[] }>();
	for (let i = 0; i < body.items.length; i++) {
		const raw = (body.items[i] ?? {}) as IncomingCheckItem;
		const parentId =
			typeof raw.parentId === 'string' && raw.parentId.trim() && raw.parentId !== 'null'
				? raw.parentId.trim()
				: null;
		const fileName = sanitizeFileName(String(raw.fileName || ''));
		const key = parentId ?? '__root__';
		let group = groups.get(key);
		if (!group) {
			group = { parentId, items: [] };
			groups.set(key, group);
		}
		group.items.push({ index: i, parentId, fileName });
	}

	const db = getPool();
	const conflicts: UploadConflictItem[] = [];

	for (const group of groups.values()) {
		const { parentId, items } = group;
		let effectiveWorkspaceId: string;

		if (parentId) {
			const { node: parent, permission } = await getEffectivePermission(locals.user, parentId);
			if (!parent || parent.type !== 'folder' || parent.is_trashed) {
				return json({ error: 'Pasta de destino inválida.' }, { status: 404 });
			}
			if (permission !== 'owner' && permission !== 'editor') {
				return json(
					{ error: 'Sem permissão para enviar arquivos para esta pasta.' },
					{ status: 403 }
				);
			}
			effectiveWorkspaceId = parent.workspace_id;
		} else {
			if (!rawWorkspaceId) {
				return json({ error: 'Selecione uma workspace para fazer upload.' }, { status: 400 });
			}
			const membership = await getWorkspaceMembership(locals.user.id, rawWorkspaceId);
			if (!membership || membership.role === 'viewer') {
				return json(
					{ error: 'Sem permissão de escrita nesta workspace.' },
					{ status: 403 }
				);
			}
			effectiveWorkspaceId = rawWorkspaceId;
		}

		const uniqueNames = Array.from(new Set(items.map((it) => it.fileName)));
		const existingMap = new Map<string, { id: string; name: string; sizeBytes: number }>();

		for (let offset = 0; offset < uniqueNames.length; offset += NAME_CHUNK_SIZE) {
			const chunk = uniqueNames.slice(offset, offset + NAME_CHUNK_SIZE);
			if (chunk.length === 0) continue;
			const placeholders = chunk.map(() => '?').join(',');
			const [rows] = await db.query<RowDataPacket[]>(
				`SELECT id, name, size_bytes
				 FROM storage_nodes
				 WHERE workspace_id = ?
				   AND ((? IS NULL AND parent_id IS NULL) OR parent_id = ?)
				   AND type = 'file'
				   AND is_trashed = 0
				   AND is_note = 0
				   AND name IN (${placeholders})
				 ORDER BY updated_at DESC, created_at DESC`,
				[effectiveWorkspaceId, parentId, parentId, ...chunk]
			);

			for (const row of rows) {
				const name = String(row.name);
				const lower = name.toLowerCase();
				if (!existingMap.has(lower)) {
					existingMap.set(lower, {
						id: String(row.id),
						name,
						sizeBytes: Number(row.size_bytes ?? 0)
					});
				}
			}
		}

		const seenInBatch = new Set<string>();
		for (const item of items) {
			const lower = item.fileName.toLowerCase();
			const existing = existingMap.get(lower);
			if (existing || seenInBatch.has(lower)) {
				conflicts.push({
					index: item.index,
					parentId: item.parentId,
					fileName: item.fileName,
					existingId: existing ? existing.id : null,
					existingName: existing ? existing.name : item.fileName,
					existingSizeBytes: existing ? existing.sizeBytes : 0
				});
			}
			seenInBatch.add(lower);
		}
	}

	conflicts.sort((a, b) => a.index - b.index);
	return json({ conflicts });
};
