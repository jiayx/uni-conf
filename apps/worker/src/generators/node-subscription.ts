import { anytlsFingerprint, asRecordObj, encodeBase64Utf8, parseNodeRow, type Row } from './common'

export function generateNodeSubscriptionBase64(nodes: Row[]): string {
  return encodeBase64Utf8(generateNodeSubscriptionRaw(nodes))
}

export function generateNodeSubscriptionRaw(nodes: Row[]): string {
  return nodes.map(nodeToSubscriptionUri).filter((uri): uri is string => uri !== null).join('\n')
}

export function nodeToSubscriptionUri(node: Row): string | null {
  const { name: rawName, server, port, protocol, parsed, extra, password, username, uuid } = parseNodeRow(node)
  if (!server || !port) return null
  const name = encodeURIComponent(rawName)
  const enc = encodeURIComponent

  switch (protocol) {
    case 'ss': {
      const cipher = String(extra.cipher ?? 'aes-256-gcm')
      return `ss://${encodeBase64Utf8(`${cipher}:${password}`)}@${server}:${port}#${name}`
    }
    case 'ssr': {
      const method = String(extra.cipher ?? extra.method ?? 'aes-256-cfb')
      const params = new URLSearchParams({ remarks: encodeBase64Url(rawName) })
      if (extra.obfsParam) params.set('obfsparam', encodeBase64Url(String(extra.obfsParam)))
      if (extra.protocolParam) params.set('protoparam', encodeBase64Url(String(extra.protocolParam)))
      if (extra.group) params.set('group', encodeBase64Url(String(extra.group)))
      const main = [server, port, String(extra.protocol ?? 'origin'), method, String(extra.obfs ?? 'plain'), encodeBase64Url(password)].join(':')
      return `ssr://${encodeBase64Url(`${main}/?${params.toString()}`)}`
    }
    case 'vmess': {
      const wsHeaders = asRecordObj(parsed.wsHeaders)
      const wsHost = (wsHeaders.Host ?? wsHeaders.host) as string | undefined
      return `vmess://${encodeBase64Utf8(JSON.stringify({
        v: '2', ps: rawName, add: server, port: String(port), id: uuid,
        aid: String(extra.alterId ?? 0), scy: String(extra.cipher ?? 'auto'),
        net: String(parsed.network ?? 'tcp'), type: 'none',
        host: wsHost ?? String(parsed.sni ?? ''), path: String(parsed.wsPath ?? ''),
        tls: parsed.tls ? 'tls' : '', sni: String(parsed.sni ?? ''),
      }))}`
    }
    case 'vless':
      return `vless://${uuid}@${server}:${port}?${buildParams(parsed, extra, { encryption: 'none' })}#${name}`
    case 'trojan':
    case 'anytls':
    case 'shadowtls':
      return formatParamUri(protocol, enc(password), server, port, buildParams(parsed, extra), name)
    case 'hysteria':
      return formatParamUri('hysteria', enc(String(parsed.password ?? extra.authStr ?? extra.auth ?? '')), server, port, buildParams(parsed, extra), name)
    case 'hysteria2':
    case 'hy2':
      return formatParamUri('hysteria2', enc(String(parsed.password ?? extra.auth ?? '')), server, port, buildParams(parsed, extra), name)
    case 'tuic':
      return formatParamUri('tuic', `${enc(uuid)}:${enc(password)}`, server, port, buildParams(parsed, extra), name)
    case 'wireguard':
      return formatParamUri('wireguard', enc(String(extra.privateKey ?? parsed.password ?? '')), server, port, buildParams(parsed, extra), name)
    case 'socks5':
    case 'http':
    case 'https': {
      const user = protocol === 'socks5' ? String(extra.username ?? parsed.uuid ?? '') : username
      const userPart = user || password ? `${enc(user)}:${enc(password)}@` : ''
      return `${protocol}://${userPart}${server}:${port}#${name}`
    }
    case 'ssh': {
      const user = username || 'root'
      const userPart = password ? `${enc(user)}:${enc(password)}@` : `${enc(user)}@`
      return `ssh://${userPart}${server}:${port}#${name}`
    }
    default:
      return null
  }
}

function formatParamUri(scheme: string, auth: string, server: string, port: number, params: string, name: string): string {
  return `${scheme}://${auth}@${server}:${port}${params ? `?${params}` : ''}#${name}`
}

function buildParams(parsed: Row, extra: Row, defaults: Record<string, string> = {}): string {
  const params = new URLSearchParams(defaults)
  const network = String(parsed.network ?? '')
  const wsPath = String(parsed.wsPath ?? '')
  const sni = String(parsed.sni ?? '')

  if (parsed.tls) params.set('security', 'tls')
  if (sni) params.set('sni', sni)
  if (parsed.skipCertVerify) params.set('allowInsecure', '1')
  if (network && network !== 'tcp') params.set('type', network)
  if (wsPath) params.set('path', wsPath)
  if (Array.isArray(extra.alpn)) params.set('alpn', extra.alpn.map(String).join(','))
  const fp = anytlsFingerprint(extra)
  if (fp) params.set('fp', fp)
  if (extra.udp !== undefined) params.set('udp', String(Boolean(extra.udp)))
  if (extra.publicKey) params.set('public-key', String(extra.publicKey))
  if (extra.presharedKey) params.set('pre-shared-key', String(extra.presharedKey))
  const addr = extra.address ?? extra.ip
  if (addr) params.set('address', Array.isArray(addr) ? addr.map(String).join(',') : String(addr))
  return params.toString()
}

const encodeBase64Url = (value: string) =>
  encodeBase64Utf8(value).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
