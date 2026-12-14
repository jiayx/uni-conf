import { load as parseYAML } from 'js-yaml'
import { isPlainRecord } from '@uni-conf/shared'
import type {
  RuleSetBehavior,
  SourceFormat,
  SourceRemoteRuleSetCandidate,
} from '@uni-conf/types'
import { isSafeRemoteHttpUrl } from './safe-remote-fetch'
import { DEFAULT_WORKSPACE_ID } from './workspaces'

export function discoverSourceRemoteRuleSets(
  rawContent: string,
  format: SourceFormat,
  baseUrl?: string,
): SourceRemoteRuleSetCandidate[] {
  if (!['auto', 'clash', 'mihomo'].includes(format)) return []

  let document: Record<string, unknown>
  try {
    const parsed = parseYAML(rawContent)
    if (!isPlainRecord(parsed)) return []
    document = parsed
  } catch {
    return []
  }

  const targetsByProvider = new Map<string, string>()
  for (const rawRule of Array.isArray(document.rules) ? document.rules : []) {
    if (typeof rawRule !== 'string') continue
    const parts = rawRule.split(',').map(part => part.trim())
    if (parts[0]?.toUpperCase() !== 'RULE-SET') continue
    const providerName = parts[1]
    const target = parts[2]
    if (providerName && target && !targetsByProvider.has(providerName)) {
      targetsByProvider.set(providerName, target)
    }
  }

  const providers = isPlainRecord(document['rule-providers']) ? document['rule-providers'] : {}
  const candidates: SourceRemoteRuleSetCandidate[] = []
  for (const [key, rawProvider] of Object.entries(providers)) {
    if (!isPlainRecord(rawProvider) || rawProvider.type !== 'http' || typeof rawProvider.url !== 'string') continue
    const providerFormat = String(rawProvider.format ?? '').toLowerCase()
    if (providerFormat === 'mrs' && rawProvider.behavior !== 'domain' && rawProvider.behavior !== 'ipcidr') continue
    const url = resolveProviderUrl(rawProvider.url, baseUrl)
    if (!url) continue
    const behavior: RuleSetBehavior = rawProvider.behavior === 'domain' || rawProvider.behavior === 'ipcidr'
      ? rawProvider.behavior
      : 'classical'
    const intervalSeconds = Number(rawProvider.interval)
    const upstreamTarget = targetsByProvider.get(key)
    candidates.push({
      key,
      name: key,
      url,
      format: providerFormat === 'mrs' ? 'mrs' : providerFormat === 'text' ? 'text' : 'mihomo',
      behavior,
      updateInterval: Number.isFinite(intervalSeconds) && intervalSeconds > 0
        ? Math.max(1, Math.round(intervalSeconds / 3600))
        : 24,
      upstreamTarget,
      referenced: Boolean(upstreamTarget),
    })
  }
  return candidates
}

export async function listSourceRemoteRuleSets(
  db: D1Database,
  sourceId: string,
  workspaceId = DEFAULT_WORKSPACE_ID,
): Promise<SourceRemoteRuleSetCandidate[] | null> {
  const source = await db.prepare(
    'SELECT raw_content, format, url FROM sources WHERE id = ? AND workspace_id = ? AND type != ?',
  ).bind(sourceId, workspaceId, 'manual').first<{
    raw_content: string | null
    format: SourceFormat
    url: string | null
  }>()
  if (!source) return null
  return discoverSourceRemoteRuleSets(source.raw_content ?? '', source.format, source.url ?? undefined)
}

function resolveProviderUrl(value: string, baseUrl?: string): string | null {
  try {
    const url = baseUrl ? new URL(value.trim(), baseUrl).toString() : value.trim()
    return isSafeRemoteHttpUrl(url) ? url : null
  } catch {
    return null
  }
}
