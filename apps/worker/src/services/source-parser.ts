import { load as parseYAML } from 'js-yaml'
import {
  buildNodeRecognitionTags,
  buildStructuredProxyConfig,
  decodeBase64UrlUtf8,
  detectCountry,
  getProxyLinkUriScheme,
  isPlainRecord,
  isSubscriptionInfoNodeName,
  parseProxyUrlParts,
  parseSingboxWireGuardEndpoint,
  readNodeNetworkOptions,
} from '@uni-conf/shared'
import { MIHOMO_TYPE_TO_PROTOCOL, SINGBOX_TYPE_TO_PROTOCOL, URI_SCHEME_TO_PROTOCOL } from '@uni-conf/types'
import type {
  NormalizedProxyConfig,
  ProxyProtocol,
  SourceFormat,
  SourceNodeGroup,
  SourceParseIssue,
} from '@uni-conf/types'
import { isUsableProxyProtocol, missingRequiredProtocolFields } from './protocol-validation'

export interface ParsedNodeRaw {
  name: string
  protocol: ProxyProtocol
  server: string
  port: number
  country?: string
  countryCode?: string
  rawConfig: Record<string, unknown>
  parsedConfig: NormalizedProxyConfig
  tags: string[]
}

export function filterUsableParsedContent(
  nodes: ParsedNodeRaw[],
  groups: SourceNodeGroup[],
): { nodes: ParsedNodeRaw[]; groups: SourceNodeGroup[]; excludedCount: number; issues: SourceParseIssue[] } {
  const inspected = nodes.map(node => ({ node, issue: parsedNodeIssue(node) }))
  const usableNodes = inspected.filter(item => !item.issue).map(item => item.node)
  const issues = inspected.flatMap(item => (item.issue ? [item.issue] : []))
  const excludedNames = new Set(inspected.filter(item => item.issue).map(item => item.node.name))
  const usableGroups = groups
    .map(group => ({
      ...group,
      memberNames: group.memberNames.filter(name => !excludedNames.has(name) && !isSubscriptionInfoNodeName(name)),
    }))
    .filter(group => group.memberNames.length > 0)

  return { nodes: usableNodes, groups: usableGroups, excludedCount: nodes.length - usableNodes.length, issues }
}

function parsedNodeIssue(node: ParsedNodeRaw): SourceParseIssue | null {
  if (isSubscriptionInfoNodeName(node.name)) {
    return { code: 'subscription-info', name: node.name, protocol: node.protocol }
  }
  if (!isUsableProxyProtocol(node.protocol)) {
    return { code: 'unsupported-protocol', name: node.name, protocol: node.protocol }
  }
  const fields = missingRequiredProtocolFields(node.protocol, node.parsedConfig, node.rawConfig)
  return fields.length > 0 ? { code: 'missing-required-field', name: node.name, protocol: node.protocol, fields } : null
}

function makeParsedNode(
  name: string,
  protocol: ProxyProtocol,
  server: string,
  port: number,
  rawConfig: Record<string, unknown>,
  parsedConfig?: NormalizedProxyConfig,
): ParsedNodeRaw {
  const countryInfo = detectCountry(name) ?? (server ? detectCountry(server, { source: 'hostname' }) : null)
  return {
    name,
    protocol,
    server,
    port,
    country: countryInfo?.country,
    countryCode: countryInfo?.countryCode,
    tags: buildNodeRecognitionTags(name),
    rawConfig,
    parsedConfig: parsedConfig ?? buildStructuredProxyConfig(protocol, server, port, rawConfig),
  }
}

const nonEmptyLines = (text: string) => text.split('\n').filter(line => line.trim().length > 0)

export function detectAndParse(
  raw: string,
  hint: SourceFormat = 'auto',
): { nodes: ParsedNodeRaw[]; groups: SourceNodeGroup[]; format: SourceFormat } {
  const trimmed = raw.trim()
  if (hint === 'clash' || hint === 'mihomo' || (hint === 'auto' && (trimmed.startsWith('proxies:') || trimmed.includes('\nproxies:')))) {
    return { nodes: parseClashYaml(trimmed), groups: parseClashGroups(trimmed), format: hint === 'auto' ? 'mihomo' : hint }
  }
  if (hint === 'shadowrocket') {
    const sectionNodes = parseClientTextConfigProxies(trimmed)
    return { nodes: sectionNodes.length > 0 ? sectionNodes : parseRawLines(nonEmptyLines(trimmed)), groups: [], format: hint }
  }
  if (hint === 'surge' || hint === 'loon' || hint === 'quantumultx' || (hint === 'auto' && /^\s*\[(Proxy|Proxy Group|General|Remote Proxy|Rule|server_local)\]/im.test(trimmed))) {
    return { nodes: parseClientTextConfigProxies(trimmed), groups: [], format: hint === 'auto' ? 'surge' : hint }
  }
  if (hint === 'singbox' || (hint === 'auto' && (trimmed.startsWith('{') || trimmed.startsWith('[')))) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>
      return { nodes: parseSingboxJson(parsed), groups: parseSingboxGroups(parsed), format: 'singbox' }
    } catch {
      if (hint === 'singbox') return { nodes: [], groups: [], format: hint }
    }
  }
  if (hint === 'base64' || hint === 'auto') {
    try {
      const nodes = parseRawLines(nonEmptyLines(atob(trimmed.replace(/\s/g, ''))))
      if (hint === 'base64' || nodes.length > 0) return { nodes, groups: [], format: 'base64' }
    } catch {
      if (hint === 'base64') return { nodes: [], groups: [], format: hint }
    }
  }
  return { nodes: parseRawLines(nonEmptyLines(trimmed)), groups: [], format: hint === 'auto' ? 'raw' : hint }
}

export function parseClashYaml(content: string): ParsedNodeRaw[] {
  const nodes: ParsedNodeRaw[] = []
  try {
    const doc = parseYAML(content)
    const proxies = isPlainRecord(doc) ? doc.proxies : undefined
    if (!Array.isArray(proxies)) return nodes

    for (const proxy of proxies) {
      if (!isPlainRecord(proxy)) continue
      const { name, type, server, port } = proxy
      if (!name || !type || !server || !port) continue
      const nameStr = String(name).trim()
      const typeStr = String(type).trim().toLowerCase()
      const serverStr = String(server).trim()
      const portNum = typeof port === 'number' ? port : parseInt(String(port), 10)
      if (!nameStr || !serverStr || Number.isNaN(portNum)) continue

      const protocol = typeStr === 'http' && hasNativeTls(proxy)
        ? 'https'
        : MIHOMO_TYPE_TO_PROTOCOL[typeStr] ?? (typeStr === 'hy2' ? 'hysteria2' : 'unknown')
      nodes.push(makeParsedNode(nameStr, protocol, serverStr, portNum, proxy))
    }
  } catch { /* Invalid YAML reported via preview/import */ }
  return nodes
}

export function parseClashGroups(content: string): SourceNodeGroup[] {
  try {
    const doc = parseYAML(content)
    const groups = isPlainRecord(doc) ? doc['proxy-groups'] : undefined
    if (!Array.isArray(groups)) return []
    return groups
      .map((group): SourceNodeGroup | null => {
        if (!isPlainRecord(group)) return null
        const name = String(group.name ?? '').trim()
        if (!name) return null
        const memberNames = (Array.isArray(group.proxies) ? group.proxies : [])
          .map(item => String(item ?? '').trim())
          .filter(item => item && !['DIRECT', 'REJECT'].includes(item.toUpperCase()))
        return memberNames.length > 0 ? { name, type: group.type ? String(group.type) : undefined, memberNames } : null
      })
      .filter((group): group is SourceNodeGroup => group !== null)
  } catch {
    return []
  }
}

const SINGBOX_PROXY_TYPES = new Set([
  'shadowsocks', 'vmess', 'vless', 'trojan', 'hysteria', 'hysteria2', 'tuic', 'anytls', 'socks', 'http', 'ssh', 'shadowtls',
])

function parseSingboxJson(data: Record<string, unknown>): ParsedNodeRaw[] {
  const nodes: ParsedNodeRaw[] = []
  if (Array.isArray(data.outbounds)) {
    for (const ob of data.outbounds as Record<string, unknown>[]) {
      const type = (ob.type as string | undefined)?.toLowerCase() ?? ''
      if (!SINGBOX_PROXY_TYPES.has(type)) continue
      const name = (ob.tag as string | null) ?? 'Unknown'
      const server = (ob.server as string | null) ?? ''
      const port = (ob.server_port as number | null) ?? 0
      if (!server || !port) continue
      const protocol = type === 'http' && hasNativeTls(ob) ? 'https' : SINGBOX_TYPE_TO_PROTOCOL[type] ?? 'unknown'
      nodes.push(makeParsedNode(name, protocol, server, port, ob))
    }
  }
  if (Array.isArray(data.endpoints)) {
    for (const endpoint of data.endpoints as Record<string, unknown>[]) {
      const parsed = parseSingboxWireGuardEndpoint(endpoint)
      if (parsed) nodes.push(makeParsedNode(parsed.name, 'wireguard', parsed.server, parsed.port, parsed.rawConfig, parsed.parsedConfig))
    }
  }
  return nodes
}

const SINGBOX_GROUP_TYPES = new Set(['selector', 'urltest', 'url-test', 'loadbalance', 'load-balance'])

export function parseSingboxGroups(data: Record<string, unknown>): SourceNodeGroup[] {
  if (!Array.isArray(data.outbounds)) return []
  return (data.outbounds as Record<string, unknown>[])
    .map((outbound): SourceNodeGroup | null => {
      const type = String(outbound.type ?? '').toLowerCase()
      const name = String(outbound.tag ?? '').trim()
      if (!SINGBOX_GROUP_TYPES.has(type) || !name) return null
      const memberNames = (Array.isArray(outbound.outbounds) ? outbound.outbounds : [])
        .map(item => String(item ?? '').trim())
        .filter(item => item && !['direct', 'block'].includes(item.toLowerCase()))
      return memberNames.length > 0 ? { name, type, memberNames } : null
    })
    .filter((group): group is SourceNodeGroup => group !== null)
}

function parseClientTextConfigProxies(content: string): ParsedNodeRaw[] {
  const iniNodes = extractIniSection(content, 'Proxy').map(parseIniProxyLine).filter((n): n is ParsedNodeRaw => n !== null)
  const qxLines = extractIniSection(content, 'server_local')
  return qxLines.length > 0 ? [...iniNodes, ...parseRawLines(qxLines)] : iniNodes
}

function extractIniSection(content: string, sectionName: string): string[] {
  const target = sectionName.toLowerCase()
  const result: string[] = []
  let inSection = false
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith(';')) continue
    const section = trimmed.match(/^\[([^\]]+)\]$/)
    if (section) { inSection = section[1]?.trim().toLowerCase() === target; continue }
    if (inSection) result.push(trimmed)
  }
  return result
}

function parseIniProxyLine(line: string): ParsedNodeRaw | null {
  const sep = line.indexOf('=')
  if (sep <= 0) return null
  const name = line.slice(0, sep).trim()
  const parts = splitCommaList(line.slice(sep + 1))
  const type = parts[0]?.trim().toLowerCase()
  const server = parts[1]?.trim()
  const port = parseInt(parts[2]?.trim() ?? '', 10)
  if (!name || !type || !server || !port) return null

  const rawConfig: Record<string, unknown> = {}
  for (const part of parts.slice(3)) {
    const idx = part.indexOf('=')
    if (idx <= 0) continue
    const rawVal = part.slice(idx + 1).trim().replace(/^(["'])(.*)\1$/, '$2')
    rawConfig[part.slice(0, idx).trim()] = rawVal === 'true' ? true : rawVal === 'false' ? false : /^-?\d+$/.test(rawVal) ? Number(rawVal) : rawVal
  }
  const protocol: ProxyProtocol = type === 'http' && hasNativeTls(rawConfig)
    ? 'https'
    : type === 'socks5' || type === 'socks' ? 'socks5'
      : type === 'hy2' ? 'hysteria2'
        : MIHOMO_TYPE_TO_PROTOCOL[type] ?? URI_SCHEME_TO_PROTOCOL[type] ?? 'unknown'
  if (protocol === 'unknown') return null

  rawConfig.password ??= rawConfig.pass
  rawConfig.username ??= rawConfig.user
  rawConfig.method ??= rawConfig['encrypt-method']
  rawConfig.cipher ??= rawConfig.method
  return makeParsedNode(name, protocol, server, port, rawConfig)
}

function splitCommaList(value: string): string[] {
  const result: string[] = []
  let current = '', quote: string | null = null
  for (const char of value) {
    if ((char === '"' || char === "'") && quote === null) { quote = char; current += char }
    else if (quote === char) { quote = null; current += char }
    else if (char === ',' && quote === null) { result.push(current.trim()); current = '' }
    else current += char
  }
  if (current.trim()) result.push(current.trim())
  return result
}

function hasNativeTls(config?: Record<string, unknown>): boolean {
  if (!config) return false
  const tls = config.tls
  if (tls === true || tls === 1 || tls === '1' || tls === 'true' || tls === 'tls') return true
  if (config.security === 'tls' || config.security === 'reality') return true
  return isPlainRecord(tls) && tls.enabled === true
}

export function parseRawLines(lines: string[]): ParsedNodeRaw[] {
  const nodes: ParsedNodeRaw[] = []
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      let node: ParsedNodeRaw | null = null
      if (trimmed.startsWith('vmess://')) node = parseVmessUri(trimmed)
      else if (trimmed.startsWith('ss://')) node = parseSsUri(trimmed)
      else if (trimmed.startsWith('ssr://')) node = parseSsrUri(trimmed)
      else if (trimmed.startsWith('trojan://')) node = parseStandardUrlUri(trimmed, 'trojan', 'Trojan')
      else if (trimmed.startsWith('vless://')) node = parseStandardUrlUri(trimmed, 'vless', 'VLESS')
      else if (trimmed.startsWith('hysteria2://') || trimmed.startsWith('hy2://')) node = parseStandardUrlUri(trimmed, 'hysteria2', 'Hysteria2')
      else if (getProxyLinkUriScheme(trimmed) !== null || trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
        node = parseGenericUrlUri(trimmed)
      }
      if (!node) continue
      const query = trimmed.includes('?') ? trimmed.slice(trimmed.indexOf('?') + 1).split('#', 1)[0] : ''
      const options = {
        ...readNodeNetworkOptions(node.parsedConfig.extra),
        ...readNodeNetworkOptions(Object.fromEntries(new URLSearchParams(query))),
      }
      Object.assign(node.rawConfig, options)
      Object.assign(node.parsedConfig.extra, options)
      nodes.push(node)
    } catch { /* Skip malformed URIs */ }
  }
  return nodes
}

function parseVmessUri(uri: string): ParsedNodeRaw | null {
  let data: Record<string, unknown>
  try { data = JSON.parse(atob(uri.slice('vmess://'.length))) as Record<string, unknown> } catch { return null }
  const name = (data.ps as string | null) ?? 'VMess'
  const server = (data.add as string | null) ?? ''
  const port = parseInt(String(data.port ?? 0), 10)
  if (!server || !port) return null
  const host = (data.host as string | undefined) ?? (data.sni as string | undefined)
  return makeParsedNode(name, 'vmess', server, port, data, {
    protocol: 'vmess',
    server,
    port,
    uuid: data.id as string,
    tls: data.tls === 'tls',
    sni: data.sni as string | undefined,
    network: data.net as NormalizedProxyConfig['network'],
    wsPath: data.path as string | undefined,
    wsHeaders: host ? { Host: host } : undefined,
    extra: data,
  })
}

function parseSsUri(uri: string): ParsedNodeRaw | null {
  const hashIdx = uri.indexOf('#')
  const name = hashIdx >= 0 ? decodeURIComponent(uri.slice(hashIdx + 1)) : 'SS'
  const main = hashIdx >= 0 ? uri.slice(5, hashIdx) : uri.slice(5)

  let creds: string
  let hostPart: string
  if (main.includes('@')) {
    const atIdx = main.lastIndexOf('@')
    hostPart = main.slice(atIdx + 1)
    try { creds = atob(main.slice(0, atIdx)) } catch { creds = main.slice(0, atIdx) }
  } else {
    let decoded: string
    try { decoded = atob(main) } catch { return null }
    const atIdx = decoded.lastIndexOf('@')
    creds = decoded.slice(0, atIdx)
    hostPart = decoded.slice(atIdx + 1)
  }

  const colonIdx = creds.indexOf(':')
  const method = creds.slice(0, colonIdx)
  const password = creds.slice(colonIdx + 1)
  const lastColon = hostPart.lastIndexOf(':')
  const server = hostPart.slice(0, lastColon)
  const port = parseInt(hostPart.slice(lastColon + 1), 10)
  if (!server || !port) return null

  const rawConfig = { method, password }
  return makeParsedNode(name, 'ss', server, port, rawConfig, {
    protocol: 'ss', server, port, password, extra: rawConfig,
  })
}

function decodeBase64Url(value: string): string {
  try { return decodeBase64UrlUtf8(value) } catch { return '' }
}

function parseSsrUri(uri: string): ParsedNodeRaw | null {
  const decoded = decodeBase64Url(uri.slice('ssr://'.length))
  if (!decoded) return null
  const sep = decoded.indexOf('/?')
  const main = sep >= 0 ? decoded.slice(0, sep) : decoded
  const params = new URLSearchParams(sep >= 0 ? decoded.slice(sep + 2) : '')
  const [server, portValue, ssrProtocol, method, obfs, passwordValue] = main.split(':')
  const port = parseInt(portValue ?? '', 10)
  const password = decodeBase64Url(passwordValue ?? '')
  if (!server || !port || !ssrProtocol || !method || !obfs || !password) return null

  const name = decodeBase64Url(params.get('remarks') ?? '') || 'SSR'
  const rawConfig: Record<string, unknown> = {
    method, password, protocol: ssrProtocol, obfs,
    obfsParam: decodeBase64Url(params.get('obfsparam') ?? '') || undefined,
    protocolParam: decodeBase64Url(params.get('protoparam') ?? '') || undefined,
    group: decodeBase64Url(params.get('group') ?? '') || undefined,
  }
  return makeParsedNode(name, 'ssr', server, port, rawConfig, {
    protocol: 'ssr', server, port, password, extra: rawConfig,
  })
}

function parseStandardUrlUri(uri: string, protocol: 'trojan' | 'vless' | 'hysteria2', defaultName: string): ParsedNodeRaw | null {
  const url = new URL(uri.replace(/^[^:]+:\/\//, 'https://'))
  const name = url.hash ? decodeURIComponent(url.hash.slice(1)) : defaultName
  const server = url.hostname
  const port = parseInt(url.port || '443', 10)
  if (!server || !port) return null

  const p = url.searchParams
  if (protocol === 'vless') {
    const rawConfig: Record<string, unknown> = {
      uuid: url.username,
      flow: p.get('flow') ?? undefined,
      security: p.get('security') ?? undefined,
      sni: p.get('sni') ?? undefined,
      network: p.get('type') ?? 'tcp',
      wsPath: p.get('path') ?? undefined,
      publicKey: p.get('public-key') ?? p.get('publicKey') ?? p.get('pbk') ?? undefined,
      shortId: p.get('short-id') ?? p.get('shortId') ?? p.get('sid') ?? undefined,
      skipCertVerify: p.get('allowInsecure') === '1' || p.get('skip-cert-verify') === 'true',
    }
    return makeParsedNode(name, 'vless', server, port, rawConfig)
  }

  const password = protocol === 'hysteria2' ? url.username || (p.get('auth') ?? '') : url.username
  const sni = p.get('sni') ?? undefined
  const skipCertVerify = protocol === 'hysteria2' ? p.get('insecure') === '1' : p.get('allowInsecure') === '1'
  const rawConfig: Record<string, unknown> = { password, sni, skipCertVerify }
  return makeParsedNode(name, protocol, server, port, rawConfig, {
    protocol, server, port, password, tls: true, sni, skipCertVerify, extra: rawConfig,
  })
}

const USERPASS_PROTOCOLS = new Set<ProxyProtocol>(['socks5', 'http', 'https', 'ssh', 'naive', 'mieru', 'trusttunnel'])
const TLS_BY_DEFAULT_PROTOCOLS = new Set<ProxyProtocol>(['https', 'hysteria', 'hysteria2', 'anytls', 'shadowtls', 'naive', 'trusttunnel', 'juicity'])

function parseGenericUrlUri(uri: string): ParsedNodeRaw | null {
  const scheme = uri.slice(0, uri.indexOf('://'))
  const protocol = URI_SCHEME_TO_PROTOCOL[scheme] ?? null
  if (!protocol) return null
  const parts = parseProxyUrlParts(uri, scheme, protocol, protocol.toUpperCase())
  if (!parts) return null
  const { name, params, port, server, uriPath, userinfo } = parts

  let username: string | undefined, password: string | undefined, uuid: string | undefined
  if (protocol === 'vless') {
    uuid = decodeURIComponent(userinfo)
  } else if (protocol === 'tuic' || protocol === 'juicity') {
    const colonIdx = userinfo.indexOf(':')
    uuid = decodeURIComponent(userinfo.slice(0, colonIdx))
    password = decodeURIComponent(userinfo.slice(colonIdx + 1))
  } else if (USERPASS_PROTOCOLS.has(protocol)) {
    if (userinfo.includes(':')) {
      const colonIdx = userinfo.indexOf(':')
      username = decodeURIComponent(userinfo.slice(0, colonIdx))
      password = decodeURIComponent(userinfo.slice(colonIdx + 1))
    } else if (userinfo) {
      username = decodeURIComponent(userinfo)
    }
  } else if (userinfo) {
    password = decodeURIComponent(userinfo)
  }

  const rawConfig: Record<string, unknown> = Object.fromEntries(params.entries())
  Object.assign(rawConfig, {
    username,
    password,
    uuid,
    tls: TLS_BY_DEFAULT_PROTOCOLS.has(protocol) || params.get('security') === 'tls' || params.get('security') === 'reality' || params.get('tls') === '1',
    sni: params.get('sni') ?? params.get('peer') ?? params.get('host') ?? undefined,
    skipCertVerify: ['allowInsecure', 'insecure'].some(k => params.get(k) === '1' || params.get(k) === 'true') || params.get('skip-cert-verify') === 'true',
    network: params.get('type') ?? params.get('network') ?? 'tcp',
    wsPath: params.get('path') ?? (uriPath && uriPath !== '/' ? uriPath : undefined),
    privateKey: params.get('private-key') ?? params.get('privateKey') ?? password,
    publicKey: params.get('public-key') ?? params.get('publicKey') ?? params.get('peer-public-key') ?? params.get('pbk') ?? undefined,
    shortId: params.get('short-id') ?? params.get('shortId') ?? params.get('sid') ?? undefined,
    presharedKey: params.get('pre-shared-key') ?? params.get('presharedKey') ?? undefined,
    ip: params.get('address') ?? params.get('ip') ?? undefined,
    alpn: params.get('alpn') ?? undefined,
    fingerprint: params.get('fp') ?? params.get('fingerprint') ?? undefined,
    psk: protocol === 'snell' ? password : params.get('psk') ?? undefined,
    key: protocol === 'sudoku' ? password : params.get('key') ?? undefined,
  })
  return makeParsedNode(name, protocol, server, port, rawConfig)
}
