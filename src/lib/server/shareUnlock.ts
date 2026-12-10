import type { Cookies } from '@sveltejs/kit';
import crypto from 'node:crypto';
import { deriveSubkey } from '$lib/server/crypto';

const UNLOCK_TTL_SECONDS = 6 * 60 * 60; // 6 hours

function cookieName(token: string): string {
	// Share tokens are base64url, safe for cookie names; hash keeps the name short and opaque
	return `lz_share_${crypto.createHash('sha256').update(token).digest('base64url').slice(0, 16)}`;
}

async function sign(token: string, passwordHash: string, exp: number): Promise<string> {
	const key = await deriveSubkey('share-unlock-proof', 32);
	return crypto
		.createHmac('sha256', key)
		.update(`${token}|${exp}|${passwordHash}`)
		.digest('base64url');
}

/**
 * Issues a short-lived HttpOnly proof that the visitor already typed the share password,
 * so downloads/previews never need the password in the URL (logs, history, Referer).
 * Bound to the current password hash: changing/removing the password invalidates it.
 */
export async function issueShareUnlockCookie(
	cookies: Cookies,
	token: string,
	passwordHash: string,
	secure: boolean
): Promise<void> {
	const exp = Math.floor(Date.now() / 1000) + UNLOCK_TTL_SECONDS;
	const sig = await sign(token, passwordHash, exp);
	cookies.set(cookieName(token), `${exp}.${sig}`, {
		path: `/api/share/${token}`,
		httpOnly: true,
		sameSite: 'lax',
		secure,
		maxAge: UNLOCK_TTL_SECONDS
	});
}

export async function hasValidShareUnlockCookie(
	cookies: Cookies,
	token: string,
	passwordHash: string
): Promise<boolean> {
	const raw = cookies.get(cookieName(token));
	if (!raw) return false;
	const dot = raw.indexOf('.');
	if (dot <= 0) return false;
	const exp = Number(raw.slice(0, dot));
	const given = raw.slice(dot + 1);
	if (!Number.isFinite(exp) || exp <= Math.floor(Date.now() / 1000)) return false;
	const expected = await sign(token, passwordHash, exp);
	const a = Buffer.from(given);
	const b = Buffer.from(expected);
	return a.length === b.length && crypto.timingSafeEqual(a, b);
}
