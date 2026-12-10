import type { Cookies } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import type { RowDataPacket } from 'mysql2/promise';
import type fs from 'node:fs';
import { getPool } from '$lib/server/db';
import { verifyPassword } from '$lib/server/crypto';
import { createFileReadStream, getFileStat, nodeStreamToWebStream } from '$lib/server/storage';
import { checkRateLimit, userContentHeaders } from '$lib/server/security';
import { hasValidShareUnlockCookie } from '$lib/server/shareUnlock';

type ResolvedShare =
	| { ok: false; error: Response }
	| { ok: true; row: RowDataPacket; stat: fs.Stats };

async function resolvePublicShare(
	token: string,
	url: URL,
	cookies: Cookies,
	clientIp: string
): Promise<ResolvedShare> {
	const db = getPool();
	const [rows] = await db.query<RowDataPacket[]>(
		`SELECT sl.*, n.name, n.mime_type, n.disk_path, n.sha256, n.is_trashed
		 FROM share_links sl
		 INNER JOIN storage_nodes n ON n.id = sl.node_id
		 INNER JOIN workspaces w ON w.id = n.workspace_id
		 WHERE sl.token = ? AND sl.is_active = 1 AND w.is_active = 1
		 LIMIT 1`,
		[token]
	);

	if (rows.length === 0 || rows[0].is_trashed || !rows[0].disk_path) {
		return { ok: false, error: new Response('Link inválido ou arquivo removido', { status: 404 }) };
	}

	const row = rows[0];
	if (row.expires_at && new Date(row.expires_at).getTime() <= Date.now()) {
		return { ok: false, error: new Response('Link expirado', { status: 410 }) };
	}
	if (row.max_downloads !== null && Number(row.download_count) >= Number(row.max_downloads)) {
		return { ok: false, error: new Response('Limite de downloads atingido', { status: 410 }) };
	}

	if (row.password_hash) {
		const passwordHash = String(row.password_hash);
		const unlocked = await hasValidShareUnlockCookie(cookies, token, passwordHash);
		if (!unlocked) {
			// Legacy ?password= support, rate-limited so it can't be used to brute-force the link
			const password = url.searchParams.get('password') || '';
			if (!password) {
				return { ok: false, error: new Response('Senha obrigatória', { status: 401 }) };
			}
			const rate = checkRateLimit(`share:${clientIp}:${token}`, 12, 5 * 60 * 1000);
			if (!rate.allowed) {
				return {
					ok: false,
					error: new Response('Muitas tentativas de senha. Aguarde alguns minutos.', {
						status: 429,
						headers: { 'Retry-After': String(rate.retryAfterSec) }
					})
				};
			}
			const ok = await verifyPassword(password.slice(0, 1024), passwordHash);
			if (!ok) {
				return { ok: false, error: new Response('Senha incorreta', { status: 401 }) };
			}
		}
	}

	let stat;
	try {
		stat = await getFileStat(String(row.disk_path));
	} catch {
		return { ok: false, error: new Response('Arquivo físico não encontrado', { status: 404 }) };
	}

	return { ok: true, row, stat };
}

function safeClientAddress(getClientAddress: () => string): string {
	try {
		return getClientAddress();
	} catch {
		return 'unknown';
	}
}

export const HEAD: RequestHandler = async ({ params, url, cookies, getClientAddress }) => {
	const resolved = await resolvePublicShare(
		params.token,
		url,
		cookies,
		safeClientAddress(getClientAddress)
	);
	if (!resolved.ok) return resolved.error;
	const { row, stat } = resolved;
	return new Response(null, {
		status: 200,
		headers: {
			...userContentHeaders(row.mime_type ? String(row.mime_type) : null),
			'Content-Length': String(stat.size),
			'Accept-Ranges': 'bytes',
			...(row.sha256 ? { ETag: `"${row.sha256}"` } : {})
		}
	});
};

export const GET: RequestHandler = async ({ params, url, request, cookies, getClientAddress }) => {
	const resolved = await resolvePublicShare(
		params.token,
		url,
		cookies,
		safeClientAddress(getClientAddress)
	);
	if (!resolved.ok) return resolved.error;
	const { row, stat } = resolved;

	const fileSize = stat.size;
	const inline = url.searchParams.get('inline') === '1';
	const etag = row.sha256 ? `"${row.sha256}"` : null;
	const ifRange = request.headers.get('if-range');
	let rangeHeader = request.headers.get('range');
	if (ifRange && etag && ifRange.trim() !== etag) {
		rangeHeader = null;
	}

	if (!inline && (!rangeHeader || rangeHeader.startsWith('bytes=0-'))) {
		const db = getPool();
		await db.query('UPDATE share_links SET download_count = download_count + 1 WHERE id = ?', [
			row.id
		]);
	}

	const encodedName = encodeURIComponent(String(row.name));
	const disposition = inline
		? `inline; filename*=UTF-8''${encodedName}`
		: `attachment; filename*=UTF-8''${encodedName}`;

	const commonHeaders: Record<string, string> = {
		...userContentHeaders(row.mime_type ? String(row.mime_type) : null),
		'Accept-Ranges': 'bytes',
		'Content-Disposition': disposition,
		...(etag ? { ETag: etag } : {})
	};

	if (rangeHeader && fileSize > 0) {
		const match = rangeHeader.match(/bytes=(\d*)-(\d*)/);
		if (match) {
			const start = match[1] ? parseInt(match[1], 10) : 0;
			const end = match[2] ? Math.min(parseInt(match[2], 10), fileSize - 1) : fileSize - 1;
			if (start <= end && start < fileSize) {
				const chunkSize = end - start + 1;
				const stream = createFileReadStream(String(row.disk_path), start, end);
				const webStream = nodeStreamToWebStream(stream);
				return new Response(webStream, {
					status: 206,
					headers: {
						...commonHeaders,
						'Content-Length': String(chunkSize),
						'Content-Range': `bytes ${start}-${end}/${fileSize}`,
						'Cache-Control': 'no-transform'
					}
				});
			}
		}
	}

	const stream = createFileReadStream(String(row.disk_path));
	const webStream = nodeStreamToWebStream(stream);

	return new Response(webStream, {
		status: 200,
		headers: {
			...commonHeaders,
			'Content-Length': String(fileSize)
		}
	});
};
