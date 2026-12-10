import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import type { RowDataPacket } from 'mysql2/promise';
import { getPool } from '$lib/server/db';
import { decryptAtRest, encryptAtRest, verifyPassword } from '$lib/server/crypto';
import {
	buildOtpAuthUri,
	generateBase32Secret,
	generateQrCodeDataUrl,
	verifyTotpCodeWithStep
} from '$lib/server/totp';
import { invalidateUserAuthCache, logAudit, revokeOtherUserSessions } from '$lib/server/auth';
import { checkRateLimit } from '$lib/server/security';

export const GET: RequestHandler = async ({ locals }) => {
	if (!locals.user) return json({ error: 'Não autenticado.' }, { status: 401 });

	const db = getPool();
	// Never let a (CSRF-able) GET silently overwrite/disable an active 2FA secret:
	// disabling requires DELETE with the current password.
	const [stateRows] = await db.query<RowDataPacket[]>(
		'SELECT totp_enabled FROM users WHERE id = ? LIMIT 1',
		[locals.user.id]
	);
	if (stateRows[0]?.totp_enabled) {
		return json(
			{ error: 'O 2FA já está ativo. Desative-o com sua senha antes de gerar uma nova chave.' },
			{ status: 409 }
		);
	}

	const secret = generateBase32Secret(20);
	const uri = buildOtpAuthUri(locals.user.username, secret);
	const qrDataUrl = await generateQrCodeDataUrl(uri);

	// Encrypt TOTP secret with AES-256-GCM (AAD bound to userId) before persisting
	const encryptedSecret = await encryptAtRest(secret, 'totp-secret', locals.user.id);

	await db.query(
		'UPDATE users SET totp_secret = ?, totp_enabled = 0, totp_last_step = NULL WHERE id = ? AND totp_enabled = 0',
		[encryptedSecret, locals.user.id]
	);

	return json({ secret, uri, qrDataUrl });
};

export const POST: RequestHandler = async ({ locals, request, getClientAddress }) => {
	if (!locals.user) return json({ error: 'Não autenticado.' }, { status: 401 });

	const rate = checkRateLimit(`2fa-enable:${locals.user.id}`, 10, 5 * 60 * 1000);
	if (!rate.allowed) {
		return json(
			{ error: `Muitas tentativas. Aguarde ${rate.retryAfterSec}s.` },
			{ status: 429, headers: { 'Retry-After': String(rate.retryAfterSec) } }
		);
	}

	const body = await request.json().catch(() => null);
	const code = String(body?.code || '').trim();

	const db = getPool();
	const [rows] = await db.query<RowDataPacket[]>(
		'SELECT totp_secret, totp_enabled FROM users WHERE id = ? LIMIT 1',
		[locals.user.id]
	);
	if (rows[0]?.totp_enabled) {
		return json({ error: 'O 2FA já está ativo nesta conta.' }, { status: 409 });
	}
	const storedSecret = rows[0]?.totp_secret ? String(rows[0].totp_secret) : null;
	if (!storedSecret) {
		return json({ error: 'Inicie a configuração do 2FA primeiro.' }, { status: 400 });
	}

	let plainSecret: string;
	try {
		plainSecret = await decryptAtRest(storedSecret, 'totp-secret', locals.user.id);
	} catch {
		return json({ error: 'Chave 2FA inválida. Gere uma nova chave.' }, { status: 400 });
	}
	const check = verifyTotpCodeWithStep(plainSecret, code);
	if (!check.valid) {
		return json({ error: 'Código de 6 dígitos inválido. Tente novamente.' }, { status: 400 });
	}

	await db.query('UPDATE users SET totp_enabled = 1, totp_last_step = ? WHERE id = ?', [
		check.step,
		locals.user.id
	]);
	invalidateUserAuthCache(locals.user.id);

	await logAudit({
		userId: locals.user.id,
		action: 'auth.2fa_enabled',
		targetType: 'user',
		targetId: locals.user.id,
		details: 'Autenticação 2FA local ativada (segredo criptografado em AES-256-GCM)',
		ipAddress: getClientAddress()
	});

	return json({ ok: true });
};

export const DELETE: RequestHandler = async ({ locals, request, getClientAddress }) => {
	if (!locals.user) return json({ error: 'Não autenticado.' }, { status: 401 });

	const rate = checkRateLimit(`2fa-disable:${locals.user.id}`, 8, 5 * 60 * 1000);
	if (!rate.allowed) {
		return json(
			{ error: `Muitas tentativas. Aguarde ${rate.retryAfterSec}s.` },
			{ status: 429, headers: { 'Retry-After': String(rate.retryAfterSec) } }
		);
	}

	const body = await request.json().catch(() => null);
	const password = String(body?.password || '').slice(0, 1024);

	const db = getPool();
	const [rows] = await db.query<RowDataPacket[]>(
		'SELECT password_hash FROM users WHERE id = ? LIMIT 1',
		[locals.user.id]
	);
	const ok = await verifyPassword(password, String(rows[0]?.password_hash || ''));
	if (!ok) {
		return json({ error: 'Senha atual incorreta.' }, { status: 401 });
	}

	await db.query(
		'UPDATE users SET totp_enabled = 0, totp_secret = NULL, totp_last_step = NULL WHERE id = ?',
		[locals.user.id]
	);
	await revokeOtherUserSessions(locals.user.id, locals.sessionId);

	await logAudit({
		userId: locals.user.id,
		action: 'auth.2fa_disabled',
		targetType: 'user',
		targetId: locals.user.id,
		details: 'Autenticação 2FA local desativada e demais sessões encerradas',
		ipAddress: getClientAddress()
	});

	return json({ ok: true });
};
