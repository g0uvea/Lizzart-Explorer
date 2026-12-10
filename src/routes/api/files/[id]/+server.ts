import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import type { RowDataPacket } from 'mysql2/promise';
import { getPool } from '$lib/server/db';
import { collectDescendantNodeIds, getEffectivePermission } from '$lib/server/permissions';
import { deleteDiskBlobIfUnreferenced, sanitizeFileName } from '$lib/server/storage';
import { getWorkspaceMembership, recalculateWorkspaceUsedBytes } from '$lib/server/workspaces';
import { logAudit } from '$lib/server/auth';

export const GET: RequestHandler = async ({ locals, params }) => {
	if (!locals.user) return json({ error: 'Não autenticado.' }, { status: 401 });

	const { node, permission } = await getEffectivePermission(locals.user, params.id);
	if (!node || !permission) {
		return json({ error: 'Item não encontrado ou sem permissão.' }, { status: 404 });
	}

	const db = getPool();
	const [starRows] = await db.query<RowDataPacket[]>(
		'SELECT 1 FROM user_starred_nodes WHERE user_id = ? AND node_id = ? LIMIT 1',
		[locals.user.id, node.id]
	);

	return json({
		node: {
			id: node.id,
			workspace_id: node.workspace_id,
			created_by: node.created_by,
			parent_id: node.parent_id,
			type: node.type,
			name: node.name,
			mime_type: node.mime_type,
			size_bytes: Number(node.size_bytes),
			sha256: node.sha256,
			is_starred: starRows.length > 0,
			is_trashed: Boolean(node.is_trashed),
			trashed_at: node.trashed_at,
			created_at: node.created_at,
			updated_at: node.updated_at,
			permission
		}
	});
};

export const PATCH: RequestHandler = async ({ locals, params, request, getClientAddress }) => {
	if (!locals.user) return json({ error: 'Não autenticado.' }, { status: 401 });

	const { node, permission } = await getEffectivePermission(locals.user, params.id);
	if (!node || !permission) {
		return json({ error: 'Item não encontrado ou sem permissão.' }, { status: 404 });
	}

	const body = await request.json().catch(() => null);
	if (!body) return json({ error: 'Dados inválidos.' }, { status: 400 });

	const db = getPool();
	const ip = getClientAddress();

	// Per-user star/unstar (independent per member; any user with access can star for themselves)
	if (typeof body.is_starred === 'boolean') {
		if (body.is_starred) {
			await db.query(
				'INSERT IGNORE INTO user_starred_nodes (user_id, node_id) VALUES (?, ?)',
				[locals.user.id, node.id]
			);
		} else {
			await db.query(
				'DELETE FROM user_starred_nodes WHERE user_id = ? AND node_id = ?',
				[locals.user.id, node.id]
			);
		}
	}

	// Restore from trash (manager or editor)
	if (body.restore === true) {
		if (permission !== 'owner' && permission !== 'editor') {
			return json({ error: 'Sem permissão para restaurar.' }, { status: 403 });
		}
		let targetParentId = node.parent_id;
		if (targetParentId) {
			const [pRows] = await db.query<RowDataPacket[]>(
				'SELECT id, is_trashed FROM storage_nodes WHERE id = ? AND workspace_id = ? LIMIT 1',
				[targetParentId, node.workspace_id]
			);
			if (pRows.length === 0 || pRows[0].is_trashed) {
				targetParentId = null;
			}
		}

		await db.query(
			'UPDATE storage_nodes SET is_trashed = 0, trashed_at = NULL, parent_id = ? WHERE id = ?',
			[targetParentId, node.id]
		);

		if (node.type === 'folder') {
			const descendants = await collectDescendantNodeIds(node.id);
			if (descendants.length > 0) {
				const ids = descendants.map((d) => d.id);
				const placeholders = ids.map(() => '?').join(',');
				await db.query(
					`UPDATE storage_nodes SET is_trashed = 0, trashed_at = NULL WHERE id IN (${placeholders})`,
					ids
				);
			}
		}

		await logAudit({
			userId: locals.user.id,
			action: 'node.restore',
			targetType: node.type,
			targetId: node.id,
			details: `Restaurado da lixeira: ${node.name}`,
			ipAddress: ip
		});
		return json({ ok: true });
	}

	// Rename (manager or editor)
	if (typeof body.name === 'string') {
		if (permission !== 'owner' && permission !== 'editor') {
			return json({ error: 'Sem permissão para renomear.' }, { status: 403 });
		}
		if (!body.name.trim()) {
			return json({ error: 'O nome não pode ficar vazio.' }, { status: 400 });
		}
		const cleanName = sanitizeFileName(body.name);
		await db.query('UPDATE storage_nodes SET name = ? WHERE id = ?', [cleanName, node.id]);
		await logAudit({
			userId: locals.user.id,
			action: 'node.rename',
			targetType: node.type,
			targetId: node.id,
			details: `Renomeado de "${node.name}" para "${cleanName}"`,
			ipAddress: ip
		});
	}

	// Move to another folder inside the same workspace (manager or editor)
	if (body.parent_id !== undefined) {
		if (permission !== 'owner' && permission !== 'editor') {
			return json({ error: 'Sem permissão para mover este item.' }, { status: 403 });
		}
		const newParentId = body.parent_id ? String(body.parent_id) : null;

		if (newParentId === node.id) {
			return json(
				{ error: 'Não é possível mover uma pasta para dentro de si mesma.' },
				{ status: 400 }
			);
		}

		if (newParentId) {
			const { node: target, permission: targetPerm } = await getEffectivePermission(
				locals.user,
				newParentId
			);
			if (
				!target ||
				target.workspace_id !== node.workspace_id ||
				target.type !== 'folder' ||
				target.is_trashed ||
				target.is_note
			) {
				return json({ error: 'Pasta de destino inválida nesta workspace.' }, { status: 400 });
			}
			// The user must also be allowed to write into the destination (users with access only to a
			// shared sub-folder must not be able to move items elsewhere in someone else's workspace).
			if (targetPerm !== 'owner' && targetPerm !== 'editor') {
				return json(
					{ error: 'Sem permissão de escrita na pasta de destino.' },
					{ status: 403 }
				);
			}

			if (node.type === 'folder') {
				const descendants = await collectDescendantNodeIds(node.id);
				if (descendants.some((d) => d.id === newParentId)) {
					return json(
						{ error: 'Não é possível mover uma pasta para uma de suas subpastas.' },
						{ status: 400 }
					);
				}
			}
		} else {
			// Moving to the workspace root requires write access to the workspace itself
			const membership = await getWorkspaceMembership(locals.user.id, node.workspace_id);
			if (!membership || membership.role === 'viewer') {
				return json(
					{ error: 'Sem permissão para mover itens para a raiz desta workspace.' },
					{ status: 403 }
				);
			}
		}

		await db.query('UPDATE storage_nodes SET parent_id = ? WHERE id = ?', [newParentId, node.id]);
		await logAudit({
			userId: locals.user.id,
			action: 'node.move',
			targetType: node.type,
			targetId: node.id,
			details: `Movido: ${node.name}`,
			ipAddress: ip
		});
	}

	return json({ ok: true });
};

export const DELETE: RequestHandler = async ({ locals, params, url, getClientAddress }) => {
	if (!locals.user) return json({ error: 'Não autenticado.' }, { status: 401 });

	const { node, permission } = await getEffectivePermission(locals.user, params.id);
	if (!node || !permission) {
		return json({ error: 'Item não encontrado.' }, { status: 404 });
	}

	const permanent = url.searchParams.get('permanent') === 'true';
	if (permanent && permission !== 'owner') {
		return json(
			{ error: 'Apenas gestores da workspace podem excluir permanentemente.' },
			{ status: 403 }
		);
	}
	if (!permanent && permission !== 'owner' && permission !== 'editor') {
		return json({ error: 'Sem permissão para excluir.' }, { status: 403 });
	}

	const db = getPool();
	const ip = getClientAddress();

	if (!permanent) {
		const now = new Date();
		await db.query('UPDATE storage_nodes SET is_trashed = 1, trashed_at = ? WHERE id = ?', [
			now,
			node.id
		]);
		if (node.type === 'folder') {
			const descendants = await collectDescendantNodeIds(node.id);
			if (descendants.length > 0) {
				const ids = descendants.map((d) => d.id);
				const placeholders = ids.map(() => '?').join(',');
				await db.query(
					`UPDATE storage_nodes SET is_trashed = 1, trashed_at = ? WHERE id IN (${placeholders})`,
					[now, ...ids]
				);
			}
		}

		await logAudit({
			userId: locals.user.id,
			action: 'node.trash',
			targetType: node.type,
			targetId: node.id,
			details: `Enviado para lixeira: ${node.name}`,
			ipAddress: ip
		});
		return json({ ok: true });
	}

	const diskPaths: string[] = [];
	if (node.disk_path) diskPaths.push(node.disk_path);

	if (node.type === 'folder') {
		const descendants = await collectDescendantNodeIds(node.id);
		for (const d of descendants) {
			if (d.disk_path) diskPaths.push(d.disk_path);
		}
	}

	await db.query('DELETE FROM storage_nodes WHERE id = ?', [node.id]);

	for (const dp of new Set(diskPaths)) {
		await deleteDiskBlobIfUnreferenced(dp);
	}

	const usedBytes = await recalculateWorkspaceUsedBytes(node.workspace_id);

	await logAudit({
		userId: locals.user.id,
		action: 'node.delete_permanent',
		targetType: node.type,
		targetId: node.id,
		details: `Excluído permanentemente: ${node.name}`,
		ipAddress: ip
	});

	return json({ ok: true, used_bytes: usedBytes });
};
