import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import type { RowDataPacket } from 'mysql2/promise';
import { getPool } from '$lib/server/db';
import { hashPassword, verifyPassword } from '$lib/server/crypto';
import { checkRateLimit } from '$lib/server/security';
import {
	invalidateUserAuthCache,
	logAudit,
	mapUserRow,
	normalizeAppLanguage,
	normalizeCountryCode,
	revokeOtherUserSessions
} from '$lib/server/auth';

export const PATCH: RequestHandler = async ({ locals, request, getClientAddress }) => {
	if (!locals.user) return json({ error: 'Não autenticado.' }, { status: 401 });

	const body = await request.json().catch(() => null);
	if (!body) return json({ error: 'Dados inválidos.' }, { status: 400 });
	const db = getPool();

	if (body.currentPassword && body.newPassword) {
		const newPassword = String(body.newPassword);
		if (newPassword.length < 8 || newPassword.length > 1024) {
			return json({ error: 'A nova senha deve ter entre 8 e 1024 caracteres.' }, { status: 400 });
		}
		const pwRate = checkRateLimit(`pwchange:${locals.user.id}`, 8, 5 * 60 * 1000);
		if (!pwRate.allowed) {
			return json(
				{ error: `Muitas tentativas. Aguarde ${pwRate.retryAfterSec}s.` },
				{ status: 429, headers: { 'Retry-After': String(pwRate.retryAfterSec) } }
			);
		}
		const [rows] = await db.query<RowDataPacket[]>(
			'SELECT password_hash FROM users WHERE id = ? LIMIT 1',
			[locals.user.id]
		);
		const ok = await verifyPassword(
			String(body.currentPassword),
			String(rows[0]?.password_hash || '')
		);
		if (!ok) {
			return json({ error: 'Senha atual incorreta.' }, { status: 400 });
		}
		const newHash = await hashPassword(newPassword);
		await db.query('UPDATE users SET password_hash = ? WHERE id = ?', [newHash, locals.user.id]);
		// Revoke all other sessions on password change for security
		await revokeOtherUserSessions(locals.user.id, locals.sessionId);

		await logAudit({
			userId: locals.user.id,
			action: 'profile.password_change',
			targetType: 'user',
			targetId: locals.user.id,
			details: 'Senha alterada pelo usuário (outras sessões encerradas)',
			ipAddress: getClientAddress()
		});
		return json({ ok: true });
	}

	const firstName =
		body.first_name !== undefined ? String(body.first_name).trim().slice(0, 80) : locals.user.first_name;
	const lastName =
		body.last_name !== undefined ? String(body.last_name).trim().slice(0, 80) : locals.user.last_name;
	const avatarColor =
		typeof body.avatar_color === 'string' && /^#[0-9a-fA-F]{6}$/.test(body.avatar_color)
			? body.avatar_color
			: locals.user.avatar_color;
	const accentColor =
		typeof body.accent_color === 'string' && /^#[0-9a-fA-F]{6}$/.test(body.accent_color)
			? body.accent_color
			: locals.user.accent_color;
	const layoutDensity =
		body.layout_density === 'compact' || body.layout_density === 'normal'
			? body.layout_density
			: locals.user.layout_density;
	const defaultViewMode =
		body.default_view_mode === 'grid' || body.default_view_mode === 'list'
			? body.default_view_mode
			: locals.user.default_view_mode;
	const defaultSortBy =
		body.default_sort_by === 'name' ||
		body.default_sort_by === 'date' ||
		body.default_sort_by === 'size'
			? body.default_sort_by
			: locals.user.default_sort_by;
	const defaultSortDir =
		body.default_sort_dir === 'asc' || body.default_sort_dir === 'desc'
			? body.default_sort_dir
			: locals.user.default_sort_dir;
	const language =
		body.language !== undefined
			? normalizeAppLanguage(body.language)
			: locals.user.language;
	const country =
		body.country !== undefined
			? normalizeCountryCode(body.country)
			: locals.user.country;

	let lastWorkspaceId = locals.user.last_workspace_id;
	if (body.last_workspace_id !== undefined) {
		if (body.last_workspace_id === null || body.last_workspace_id === '') {
			lastWorkspaceId = null;
		} else if (typeof body.last_workspace_id === 'string') {
			const candidate = body.last_workspace_id.trim();
			const [wsRows] = await db.query<RowDataPacket[]>(
				`SELECT wm.workspace_id
				 FROM workspace_members wm
				 INNER JOIN workspaces w ON w.id = wm.workspace_id
				 WHERE wm.user_id = ? AND wm.workspace_id = ? AND w.is_active = 1
				 LIMIT 1`,
				[locals.user.id, candidate]
			);
			if (wsRows.length > 0) {
				lastWorkspaceId = candidate;
			}
		}
	}

	const rightSidebarOpen =
		typeof body.right_sidebar_open === 'boolean'
			? body.right_sidebar_open
			: locals.user.right_sidebar_open;

	if (firstName.length < 2 || lastName.length < 2) {
		return json({ error: 'Nome e Sobrenome devem ter pelo menos 2 caracteres.' }, { status: 400 });
	}

	await db.query(
		`UPDATE users
		 SET first_name = ?, last_name = ?, avatar_color = ?, accent_color = ?,
		     layout_density = ?, default_view_mode = ?, default_sort_by = ?, default_sort_dir = ?,
		     language = ?, country = ?, last_workspace_id = ?, right_sidebar_open = ?
		 WHERE id = ?`,
		[
			firstName,
			lastName,
			avatarColor,
			accentColor,
			layoutDensity,
			defaultViewMode,
			defaultSortBy,
			defaultSortDir,
			language,
			country,
			lastWorkspaceId,
			rightSidebarOpen === null ? null : rightSidebarOpen ? 1 : 0,
			locals.user.id
		]
	);

	invalidateUserAuthCache(locals.user.id);

	const [updated] = await db.query<RowDataPacket[]>(
		`SELECT id, username, first_name, last_name, role, is_active,
		        avatar_color, avatar_path, accent_color, layout_density,
		        default_view_mode, default_sort_by, default_sort_dir, language, country,
		        last_workspace_id, right_sidebar_open, totp_enabled, created_at
		 FROM users WHERE id = ?`,
		[locals.user.id]
	);

	return json({ user: mapUserRow(updated[0]) });
};
