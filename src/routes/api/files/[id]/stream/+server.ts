import type { RequestHandler } from './$types';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { getEffectivePermission } from '$lib/server/permissions';
import { getOrCreateWebVideoPreview } from '$lib/server/media';
import { nodeStreamToWebStream } from '$lib/server/storage';
import { getPerformanceConfig } from '$lib/server/performance';
import { getFileCategory } from '$lib/utils';

export const HEAD: RequestHandler = async ({ locals, params }) => {
	if (!locals.user) return new Response(null, { status: 401 });
	const { node, permission } = await getEffectivePermission(locals.user, params.id);
	if (!node || !permission || node.type !== 'file' || !node.disk_path || node.is_trashed) {
		return new Response(null, { status: 404 });
	}
	if (getFileCategory('file', node.mime_type, node.name) !== 'video') {
		return new Response(null, { status: 400 });
	}
	const previewPath = await getOrCreateWebVideoPreview({
		nodeId: node.id,
		diskPath: node.disk_path,
		sha256: node.sha256
	});
	if (!previewPath) return new Response(null, { status: 422 });
	const stat = await fsp.stat(previewPath);
	return new Response(null, {
		status: 200,
		headers: {
			'Content-Type': 'video/mp4',
			'Content-Length': String(stat.size),
			'Accept-Ranges': 'bytes'
		}
	});
};

export const GET: RequestHandler = async ({ locals, params, request }) => {
	if (!locals.user) {
		return new Response('Não autenticado.', { status: 401 });
	}

	const { node, permission } = await getEffectivePermission(locals.user, params.id);
	if (!node || !permission || node.type !== 'file' || !node.disk_path || node.is_trashed) {
		return new Response('Vídeo não encontrado.', { status: 404 });
	}

	if (getFileCategory('file', node.mime_type, node.name) !== 'video') {
		return new Response('Formato não é vídeo.', { status: 400 });
	}

	const previewPath = await getOrCreateWebVideoPreview({
		nodeId: node.id,
		diskPath: node.disk_path,
		sha256: node.sha256
	});
	if (!previewPath) {
		return new Response('Não foi possível converter o vídeo para reprodução web.', { status: 422 });
	}

	let stat;
	try {
		stat = await fsp.stat(previewPath);
	} catch {
		return new Response('Preview de vídeo indisponível.', { status: 404 });
	}

	const fileSize = stat.size;
	const rangeHeader = request.headers.get('range');
	const highWaterMark = getPerformanceConfig().streamHighWaterMark;

	const commonHeaders: Record<string, string> = {
		'Content-Type': 'video/mp4',
		'Accept-Ranges': 'bytes',
		'X-Lizzart-Stream': 'h264-web',
		'Cache-Control': 'private, no-transform, max-age=3600'
	};

	if (rangeHeader && fileSize > 0) {
		const match = rangeHeader.match(/bytes=(\d*)-(\d*)/);
		if (match) {
			const start = match[1] ? parseInt(match[1], 10) : 0;
			const end = match[2] ? Math.min(parseInt(match[2], 10), fileSize - 1) : fileSize - 1;
			if (start <= end && start < fileSize) {
				const chunkSize = end - start + 1;
				const stream = fs.createReadStream(previewPath, { start, end, highWaterMark });
				return new Response(nodeStreamToWebStream(stream), {
					status: 206,
					headers: {
						...commonHeaders,
						'Content-Length': String(chunkSize),
						'Content-Range': `bytes ${start}-${end}/${fileSize}`
					}
				});
			}
			return new Response('Range Not Satisfiable', {
				status: 416,
				headers: { 'Content-Range': `bytes */${fileSize}` }
			});
		}
	}

	const stream = fs.createReadStream(previewPath, { highWaterMark });
	return new Response(nodeStreamToWebStream(stream), {
		status: 200,
		headers: {
			...commonHeaders,
			'Content-Length': String(fileSize)
		}
	});
};
