import type { RequestHandler } from './$types';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { getEffectivePermission } from '$lib/server/permissions';
import { getOrCreateWebImagePreview } from '$lib/server/media';
import { nodeStreamToWebStream } from '$lib/server/storage';
import { getFileCategory } from '$lib/utils';

export const GET: RequestHandler = async ({ locals, params }) => {
	if (!locals.user) {
		return new Response('Não autenticado.', { status: 401 });
	}

	const { node, permission } = await getEffectivePermission(locals.user, params.id);
	if (!node || !permission || node.type !== 'file' || !node.disk_path || node.is_trashed) {
		return new Response('Imagem não encontrada.', { status: 404 });
	}

	if (getFileCategory('file', node.mime_type, node.name) !== 'image') {
		return new Response('Formato não é imagem.', { status: 400 });
	}

	const previewAbsPath = await getOrCreateWebImagePreview({
		nodeId: node.id,
		diskPath: node.disk_path,
		sha256: node.sha256,
		fileName: node.name
	});

	if (!previewAbsPath) {
		return new Response('Não foi possível converter esta imagem para visualização web.', {
			status: 422
		});
	}

	let stat;
	try {
		stat = await fsp.stat(previewAbsPath);
	} catch {
		return new Response('Preview indisponível.', { status: 404 });
	}

	const stream = fs.createReadStream(previewAbsPath);
	return new Response(nodeStreamToWebStream(stream), {
		status: 200,
		headers: {
			'Content-Type': 'image/jpeg',
			'Content-Length': String(stat.size),
			'X-Lizzart-Preview': 'web-jpeg',
			'Cache-Control': 'private, max-age=86400'
		}
	});
};
