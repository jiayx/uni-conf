async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}

export async function buildContentEtag(content: string): Promise<string> {
  return `"${await sha256Hex(content)}"`
}

export function requestMatchesEtag(request: Request, etag: string): boolean {
  const candidates = request.headers.get('if-none-match')
  if (!candidates) return false
  return candidates.split(',').some((candidate) => {
    const normalized = candidate.trim()
    return normalized === '*' || normalized === etag || normalized === `W/${etag}`
  })
}

export async function buildPrivateCacheKey(
  namespace: string,
  version: number,
  value: string,
): Promise<string> {
  if (!/^[a-z0-9-]+$/i.test(namespace)) throw new Error('Invalid cache-key namespace')
  if (!Number.isInteger(version) || version <= 0) throw new Error('Invalid cache-key version')
  return `${namespace}:v${version}:${await sha256Hex(value)}`
}
