let studioToken = '';

export function setStudioToken(token: string): void {
  studioToken = token;
}

export function getStudioToken(): string {
  return studioToken;
}

export function assetUrl(assetId: string, download = false): string {
  const params = new URLSearchParams();
  if (studioToken) params.set('st', studioToken);
  if (download) params.set('download', '1');
  const qs = params.toString();
  return `/api/assets/${encodeURIComponent(assetId)}/file${qs ? `?${qs}` : ''}`;
}

export async function apiFetch<T>(
  url: string,
  options: RequestInit = {}
): Promise<T> {
  const headers = new Headers(options.headers);
  if (studioToken) {
    headers.set('X-Studio-Token', studioToken);
  }
  if (options.body && !(options.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(url, {
    ...options,
    headers,
    credentials: 'include',
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg =
      (data as { message?: string; error?: string }).message ||
      (data as { error?: string }).error ||
      `Request failed (${res.status})`;
    const err = new Error(msg) as Error & {
      status?: number;
      code?: string;
      requiresPaidKey?: boolean;
      alternativeModelId?: string;
    };
    err.status = res.status;
    err.code = (data as { code?: string }).code;
    err.requiresPaidKey = (data as { requiresPaidKey?: boolean }).requiresPaidKey;
    err.alternativeModelId = (data as { alternativeModelId?: string }).alternativeModelId;
    throw err;
  }

  return data as T;
}

export async function uploadStudioFile(
  file: File,
  title?: string,
  projectId?: string
): Promise<{ asset: import('../types').StudioAsset }> {
  const form = new FormData();
  form.append('file', file);
  if (title) form.append('title', title);
  if (projectId) form.append('projectId', projectId);

  return apiFetch('/api/assets/upload', {
    method: 'POST',
    body: form,
  });
}
