import type { RequestHandler } from './$types';
import fs from 'node:fs';
import { getEffectivePermission } from '$lib/server/permissions';
import { getOrCreateSquareThumbnail } from '$lib/server/thumbnails';
import { createFileReadStream, getFileStat, nodeStreamToWebStream } from '$lib/server/storage';
import { getFileCategory, needsWebImagePreview } from '$lib/utils';
import { userContentHeaders } from '$lib/server/security';

export const GET: RequestHandler = async ({ locals, params }) => {
	if (!locals.user) {
		return new Response('Não autenticado.', { status: 401 });
	}

	const { node, permission } = await getEffectivePermission(locals.user, params.id);
	if (!node || !permission || node.type !== 'file' || !node.disk_path || node.is_trashed) {
		return new Response('Arquivo não encontrado.', { status: 404 });
	}

	const category = getFileCategory('file', node.mime_type, node.name);
	if (category !== 'image' && category !== 'video') {
		return new Response('Thumbnail não suportada para este formato.', { status: 400 });
	}

	// SVG images can be served directly
	if ((node.mime_type || '').toLowerCase() === 'image/svg+xml' || node.name.toLowerCase().endsWith('.svg')) {
		const stat = await getFileStat(node.disk_path);
		const stream = createFileReadStream(node.disk_path);
		return new Response(nodeStreamToWebStream(stream), {
			status: 200,
			headers: {
				...userContentHeaders('image/svg+xml'),
				'Content-Length': String(stat.size),
				'Cache-Control': 'private, max-age=86400'
			}
		});
	}

	const thumbAbsPath = await getOrCreateSquareThumbnail({
		nodeId: node.id,
		diskPath: node.disk_path,
		sha256: node.sha256,
		category
	});

	if (thumbAbsPath) {
		const stat = await fs.promises.stat(thumbAbsPath);
		const stream = fs.createReadStream(thumbAbsPath);
		const isWebp = thumbAbsPath.toLowerCase().endsWith('.webp');
		return new Response(nodeStreamToWebStream(stream), {
			status: 200,
			headers: {
				'Content-Type': isWebp ? 'image/webp' : 'image/jpeg',
				'Content-Length': String(stat.size),
				'Cache-Control': 'private, max-age=86400'
			}
		});
	}

	// Fallback for browser-native images if FFmpeg couldn't generate a thumb (never stream raw HEIC/TIFF to <img>)
	if (category === 'image' && !needsWebImagePreview(node.mime_type, node.name)) {
		const stat = await getFileStat(node.disk_path);
		const stream = createFileReadStream(node.disk_path);
		return new Response(nodeStreamToWebStream(stream), {
			status: 200,
			headers: {
				...userContentHeaders(node.mime_type || 'image/jpeg'),
				'Content-Length': String(stat.size),
				'Cache-Control': 'private, max-age=3600'
			}
		});
	}

	return new Response('Não foi possível gerar thumbnail.', { status: 404 });
};
