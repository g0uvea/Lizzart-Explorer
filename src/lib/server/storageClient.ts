const STORAGE_SERVICE_URL =
	process.env.STORAGE_SERVICE_URL ||
	`http://${process.env.STORAGE_HOST || '127.0.0.1'}:${process.env.STORAGE_PORT || '3003'}`;

export async function callZigStorageJson<T = { ok: boolean }>(
	endpoint: string,
	payload?: Record<string, unknown>,
	timeoutMs = 30_000
): Promise<T | null> {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	try {
		const res = await fetch(`${STORAGE_SERVICE_URL}${endpoint}`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: payload ? JSON.stringify(payload) : '{}',
			signal: controller.signal
		});
		if (!res.ok) return null;
		return (await res.json()) as T;
	} catch {
		return null;
	} finally {
		clearTimeout(timer);
	}
}

export async function zigWriteChunkStream(params: {
	tempRelPath: string;
	offset: number;
	totalBytes: number;
	maxChunkBytes: number;
	expectedSha256?: string | null;
	body: ReadableStream<Uint8Array>;
}): Promise<{ ok: true; bytesWritten: number; sha256: string } | { ok: false; status: number; error: string } | null> {
	const qs = new URLSearchParams({
		path: params.tempRelPath,
		offset: String(params.offset),
		total: String(params.totalBytes),
		max: String(params.maxChunkBytes)
	});
	if (params.expectedSha256) qs.set('sha256', params.expectedSha256);

	try {
		const res = await fetch(`${STORAGE_SERVICE_URL}/chunks/write?${qs.toString()}`, {
			method: 'PUT',
			headers: { 'Content-Type': 'application/octet-stream' },
			body: params.body,
			// @ts-expect-error Bun/Undici streaming request duplex option
			duplex: 'half'
		});
		const data = (await res.json().catch(() => null)) as {
			ok?: boolean;
			bytesWritten?: number;
			sha256?: string;
			error?: string;
		} | null;

		if (res.ok && data?.ok && typeof data.bytesWritten === 'number' && data.sha256) {
			return { ok: true, bytesWritten: data.bytesWritten, sha256: data.sha256 };
		}
		if (data?.error) {
			return { ok: false, status: res.status, error: data.error };
		}
		return null;
	} catch {
		return null;
	}
}

export async function zigWriteBlobBuffer(
	buffer: Buffer,
	options?: { workspaceId?: string; fileName?: string }
): Promise<{
	diskPath: string;
	sizeBytes: number;
	sha256: string;
} | null> {
	try {
		const qs = new URLSearchParams();
		if (options?.workspaceId) qs.set('workspaceId', options.workspaceId);
		if (options?.fileName) qs.set('fileName', options.fileName);
		const queryStr = qs.toString();
		const url = `${STORAGE_SERVICE_URL}/blobs/write${queryStr ? `?${queryStr}` : ''}`;
		const res = await fetch(url, {
			method: 'POST',
			headers: { 'Content-Type': 'application/octet-stream' },
			body: new Uint8Array(buffer)
		});
		if (!res.ok) return null;
		const data = (await res.json()) as {
			ok?: boolean;
			diskPath?: string;
			sizeBytes?: number;
			sha256?: string;
		};
		if (data.ok && data.diskPath && typeof data.sizeBytes === 'number' && data.sha256) {
			return {
				diskPath: data.diskPath,
				sizeBytes: data.sizeBytes,
				sha256: data.sha256
			};
		}
		return null;
	} catch {
		return null;
	}
}

export async function zigStreamBlob(
	relPath: string,
	rangeHeader?: string | null
): Promise<Response | null> {
	const qs = new URLSearchParams({ path: relPath });
	const headers: Record<string, string> = {};
	if (rangeHeader) headers.Range = rangeHeader;
	try {
		const res = await fetch(`${STORAGE_SERVICE_URL}/blobs/read?${qs.toString()}`, {
			method: 'GET',
			headers
		});
		if (res.status === 200 || res.status === 206 || res.status === 416) {
			return res;
		}
		return null;
	} catch {
		return null;
	}
}

export async function zigCompressGzip(source: string, output: string, level = 6) {
	return callZigStorageJson<{ ok: boolean; inputBytes: number; outputBytes: number; sha256: string }>(
		'/compress/gzip',
		{ source, output, level },
		120_000
	);
}

export async function zigDecompressGzip(source: string, output: string) {
	return callZigStorageJson<{ ok: boolean; inputBytes: number; outputBytes: number; sha256: string }>(
		'/compress/gunzip',
		{ source, output },
		120_000
	);
}
