import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { logAudit } from '$lib/server/auth';
import { getDiskFreeBytes } from '$lib/server/storage';
import {
	getLastMaintenanceReport,
	runStorageMaintenance
} from '$lib/server/maintenance';

export const GET: RequestHandler = async ({ locals }) => {
	if (!locals.user || locals.user.role !== 'admin') {
		return json({ error: 'Acesso restrito.' }, { status: 403 });
	}
	const diskFreeBytes = await getDiskFreeBytes();
	return json({
		diskFreeBytes,
		lastReport: getLastMaintenanceReport()
	});
};

export const POST: RequestHandler = async ({ locals, getClientAddress }) => {
	if (!locals.user || locals.user.role !== 'admin') {
		return json({ error: 'Acesso restrito.' }, { status: 403 });
	}
	const report = await runStorageMaintenance({ aggressive: true });
	await logAudit({
		userId: locals.user.id,
		action: 'admin.maintenance',
		targetType: 'storage',
		targetId: 'global',
		details: `Manutenção executada: ${report.removedSessions} sessões, ${report.removedChunks} chunks, ${report.removedOrphanBlobs} blobs órfãos, ${report.freedBytes} bytes liberados`,
		ipAddress: getClientAddress()
	});
	return json({ report });
};
