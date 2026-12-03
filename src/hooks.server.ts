import { json, redirect, type Handle, type HandleServerError } from '@sveltejs/kit';
import { ensureDatabaseReady, hasAnyAdmin } from '$lib/server/db';
import {
	ACCESS_COOKIE_NAME,
	REFRESH_COOKIE_NAME,
	authenticateRequest,
	clearSessionCookie
} from '$lib/server/auth';
import {
	applySecurityHeaders,
	isRequestSecure,
	verifyCsrfOrigin
} from '$lib/server/security';
import { ensureBackupSchedulerStarted } from '$lib/server/backup';
import { ensureMaintenanceSchedulerStarted } from '$lib/server/maintenance';

const globalGuards = globalThis as typeof globalThis & { __lizzartProcessGuards?: boolean };
if (!globalGuards.__lizzartProcessGuards) {
	globalGuards.__lizzartProcessGuards = true;
	process.on('unhandledRejection', (reason) => {
		console.error('[Lizzart UnhandledRejection]', reason);
	});
	process.on('uncaughtException', (err) => {
		console.error('[Lizzart UncaughtException]', err);
	});
}

export const handleError: HandleServerError = ({ error, event }) => {
	console.error('[Lizzart ServerError]', event.request.method, event.url.pathname, error);
	return {
		message: 'Erro interno inesperado no servidor.'
	};
};

export const handle: Handle = async ({ event, resolve }) => {
	const pathname = event.url.pathname;
	const secure = isRequestSecure(event.request, event.url);

	// Defense-in-depth CSRF Origin / Sec-Fetch-Site verification for mutating API routes
	if (pathname.startsWith('/api/') && !verifyCsrfOrigin(event.request, event.url)) {
		return applySecurityHeaders(
			json({ error: 'Origem da requisição bloqueada pela proteção CSRF.' }, { status: 403 }),
			pathname,
			secure
		);
	}

	await ensureDatabaseReady();
	ensureBackupSchedulerStarted();
	ensureMaintenanceSchedulerStarted();

	event.locals.user = null;
	event.locals.sessionId = null;

	const hasAnyCookie =
		Boolean(event.cookies.get(ACCESS_COOKIE_NAME)) ||
		Boolean(event.cookies.get(REFRESH_COOKIE_NAME));

	if (hasAnyCookie) {
		const ua = event.request.headers.get('user-agent');
		let ip: string | null = null;
		try {
			ip = event.getClientAddress();
		} catch {
			ip = null;
		}
		const auth = await authenticateRequest(event.cookies, ua, ip, secure);
		if (auth) {
			event.locals.user = auth.user;
			event.locals.sessionId = auth.sessionId;
		} else {
			clearSessionCookie(event.cookies);
		}
	}

	const isApiOrStatic = pathname.startsWith('/api/') || pathname.startsWith('/_app/');
	if (!isApiOrStatic && pathname !== '/setup') {
		const adminExists = await hasAnyAdmin();
		if (!adminExists) {
			throw redirect(302, '/setup');
		}
	}

	const response = await resolve(event);
	return applySecurityHeaders(response, pathname, secure);
};
