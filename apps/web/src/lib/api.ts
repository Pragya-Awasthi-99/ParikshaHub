import { notifyTrackedRequestStart } from '../components/LoadingContext';

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
  }
}

export function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}

export async function apiJson<T>(
  url: string,
  init?: RequestInit & { trackLoading?: boolean },
): Promise<T> {
  const { trackLoading = true, ...fetchInit } = init ?? {};
  const headers = new Headers(fetchInit.headers ?? {});
  if (fetchInit.body && !headers.has('content-type')) {
    headers.set('content-type', 'application/json');
  }
  const done = trackLoading ? notifyTrackedRequestStart() : null;
  try {
    const res = await fetch(url, {
      ...fetchInit,
      headers,
      credentials: 'include',
    });
    const text = await res.text();
    let parsed: Record<string, unknown> = {};
    if (text) {
      try {
        parsed = JSON.parse(text) as Record<string, unknown>;
      } catch {
        parsed = { error: text };
      }
    }
    if (!res.ok) {
      const msg =
        typeof parsed.error === 'string'
          ? parsed.error
          : `Request failed with HTTP ${res.status}`;
      throw new ApiError(res.status, msg, parsed.details);
    }
    return parsed as unknown as T;
  } finally {
    done?.();
  }
}

export function formatIst(isoOrDate: string | Date | null | undefined): string {
  if (!isoOrDate) return 'Not available';
  const d = typeof isoOrDate === 'string' ? new Date(isoOrDate) : isoOrDate;
  if (Number.isNaN(d.getTime())) return String(isoOrDate);
  return `${new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(d)} IST`;
}

export function formatIstDate(isoOrDate: string | Date | null | undefined): string {
  if (!isoOrDate) return 'Not available';
  const d = typeof isoOrDate === 'string' ? new Date(isoOrDate) : isoOrDate;
  if (Number.isNaN(d.getTime())) return String(isoOrDate);
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(d);
}
