import {
  DEFAULT_HEALTH_CHECK,
  getRuleCompatibilityLevel,
  getRuleNoResolveHandling,
  isLoonTransportSupported,
  isRuleSetFormatCompatible,
  resolveRuleForExport,
} from '@uni-conf/shared'
import { DEFAULT_FAKE_IP_POLICY, inlineRealIpDomains } from './dns-policy'
import { resolveRemoteRuleSetRowForExport } from './remote-rule-set-resolver'
import {
  anytlsFingerprint,
  ASN_MMDB_URL,
  asRecordObj,
  type ClientGeneratorOptions,
  collectGroupMembers,
  configStringArray,
  defaultPolicy,
  GEOIP_MMDB_URL,
  healthCheckUrl,
  isNativeOutletGroup,
  LOCAL_PROXY_BYPASS_ENTRIES,
  MAINLAND_DNS_BOOTSTRAP,
  MAINLAND_DOH_SERVERS,
  nativePolicyName,
  parseNodeRow,
  parseWireGuardAddresses,
  parseWireGuardReservedBytes,
  quoteIniValue,
  resolveRowGroupName,
  type Row,
  sortRemoteRuleSetRows,
  splitOrderedRuleRows,
  TUN_EXCLUDED_ROUTE_ENTRIES,
} from './common'

type RuleCompatibilityType = Parameters<typeof getRuleCompatibilityLevel>[0]

function appendBool(fields: string[], key: string, value: unknown): void {
  if (value !== undefined) fields.push(`${key}=${Boolean(value)}`)
}

function appendLoonTransport(fields: string[], parsed: Row, extra: Row): void {
  const transport = String(parsed.network ?? 'tcp')
  fields.push(`transport=${transport}`)
  if (transport !== 'ws' && transport !== 'http') return
  fields.push(`path=${String(parsed.wsPath ?? extra.wsPath ?? '/')}`)
  const headers = asRecordObj(parsed.wsHeaders)
  const host = headers.Host ?? headers.host ?? parsed.sni
  if (host) fields.push(`host=${String(host)}`)
}

function appendLoonTls(fields: string[], parsed: Row, includeOverTls = true): void {
  if (includeOverTls) fields.push(`over-tls=${Boolean(parsed.tls)}`)
  if (parsed.sni) fields.push(`sni=${String(parsed.sni)}`)
  if (parsed.skipCertVerify !== undefined) fields.push(`skip-cert-verify=${Boolean(parsed.skipCertVerify)}`)
}

function nodeToLoonProxy(node: Row): string | null {
  const { name, server, port, protocol, parsed, extra, password, username, uuid } = parseNodeRow(node)
  let fields: string[]
  switch (protocol) {
    case 'ss': {
      fields = ['Shadowsocks', server, String(port), String(extra.cipher ?? extra.method ?? 'aes-256-gcm'), quoteIniValue(password)]
      const obfs = String(extra.obfs ?? '')
      if (obfs === 'http' || obfs === 'tls') {
        fields.push(`obfs-name=${obfs}`)
        if (extra.obfsHost ?? extra.obfsParam) fields.push(`obfs-host=${String(extra.obfsHost ?? extra.obfsParam)}`)
        if (extra.obfsUri) fields.push(`obfs-uri=${String(extra.obfsUri)}`)
      }
      appendBool(fields, 'fast-open', extra.fastOpen)
      appendBool(fields, 'udp', extra.udp)
      break
    }
    case 'ssr': {
      fields = [
        'ShadowsocksR', server, String(port), String(extra.cipher ?? extra.method ?? 'aes-256-cfb'),
        quoteIniValue(password), `protocol=${String(extra.protocol ?? 'origin')}`,
      ]
      if (extra.protocolParam) fields.push(`protocol-param=${String(extra.protocolParam)}`)
      fields.push(`obfs=${String(extra.obfs ?? 'plain')}`)
      if (extra.obfsParam) fields.push(`obfs-param=${String(extra.obfsParam)}`)
      appendBool(fields, 'fast-open', extra.fastOpen)
      appendBool(fields, 'udp', extra.udp)
      break
    }
    case 'vmess': {
      if (!isLoonTransportSupported(parsed.network)) return null
      const cipher = ['aes-128-gcm', 'chacha20-poly1305'].includes(String(extra.cipher ?? '')) ? String(extra.cipher) : 'aes-128-gcm'
      fields = ['vmess', server, String(port), cipher, quoteIniValue(uuid)]
      appendLoonTransport(fields, parsed, extra)
      fields.push(`alterId=${Number(extra.alterId ?? 0)}`)
      appendLoonTls(fields, parsed)
      appendBool(fields, 'udp', extra.udp)
      break
    }
    case 'vless':
      if (!isLoonTransportSupported(parsed.network)) return null
      fields = ['VLESS', server, String(port), quoteIniValue(uuid)]
      appendLoonTransport(fields, parsed, extra)
      appendLoonTls(fields, parsed)
      appendBool(fields, 'udp', extra.udp)
      break
    case 'trojan': {
      if (!isLoonTransportSupported(parsed.network)) return null
      fields = ['trojan', server, String(port), quoteIniValue(password)]
      appendLoonTransport(fields, parsed, extra)
      appendLoonTls(fields, parsed, false)
      const alpn = Array.isArray(extra.alpn) ? extra.alpn.map(String).filter(Boolean) : []
      if (alpn.length === 1) fields.push(`alpn=${alpn[0]}`)
      appendBool(fields, 'udp', extra.udp)
      break
    }
    case 'hysteria2':
      fields = ['Hysteria2', server, String(port), quoteIniValue(password || String(extra.auth ?? ''))]
      appendLoonTls(fields, parsed, false)
      if (extra.obfs === 'salamander' && extra.obfsPassword) fields.push(`salamander-password=${quoteIniValue(String(extra.obfsPassword))}`)
      appendBool(fields, 'udp', extra.udp)
      appendBool(fields, 'fast-open', extra.fastOpen)
      break
    case 'anytls': {
      fields = ['AnyTLS', server, String(port), quoteIniValue(password)]
      appendLoonTls(fields, parsed, false)
      appendBool(fields, 'udp', extra.udp)
      const fp = anytlsFingerprint(extra)
      if (fp) fields.push(`tls-profile=${fp}`)
      break
    }
    case 'http':
    case 'https':
      fields = [protocol, server, String(port)]
      if (username || password) fields.push(quoteIniValue(username), quoteIniValue(password))
      if (protocol === 'https') appendLoonTls(fields, parsed, false)
      break
    case 'socks5':
      fields = ['socks5', server, String(port)]
      if (username || password) fields.push(quoteIniValue(username), quoteIniValue(password))
      appendLoonTls(fields, parsed, false)
      appendBool(fields, 'udp', extra.udp)
      break
    case 'wireguard': {
      const { ipv4, ipv6 } = parseWireGuardAddresses(extra)
      const privateKey = String(extra.privateKey ?? extra['private-key'] ?? '')
      const publicKey = String(extra.publicKey ?? extra['public-key'] ?? '')
      if (!privateKey || !publicKey || (!ipv4 && !ipv6)) return null
      fields = ['wireguard']
      if (ipv4) fields.push(`interface-ip=${ipv4}`)
      if (ipv6) fields.push(`interface-ipV6=${ipv6}`)
      fields.push(`private-key=${quoteIniValue(privateKey)}`)
      if (extra.mtu !== undefined) fields.push(`mtu=${Number(extra.mtu)}`)
      const dns = configStringArray(extra.dns)
      if (dns.length > 0) fields.push(`dns=${dns.join('|')}`)
      const peerFields = [
        `public-key=${quoteIniValue(publicKey)}`,
        `allowed-ips=${quoteIniValue(configStringArray(extra.allowedIPs ?? extra.allowedIps ?? extra.allowed_ips).join(',') || '0.0.0.0/0')}`,
        `endpoint=${server}:${port}`,
      ]
      const psk = extra.presharedKey ?? extra['pre-shared-key']
      if (psk) peerFields.splice(1, 0, `preshared-key=${quoteIniValue(String(psk))}`)
      const reserved = parseWireGuardReservedBytes(extra.reserved)
      if (reserved) peerFields.splice(1, 0, `reserved=[${reserved.join(',')}]`)
      fields.push(`peers=[{${peerFields.join(',')}}]`)
      appendBool(fields, 'udp', extra.udp ?? true)
      return `${name} = ${fields.join(',')}`
    }
    default:
      return null
  }
  if (extra.blockQuic !== undefined) fields.push(`block-quic=${extra.blockQuic}`)
  return `${name} = ${fields.join(',')}`
}

function groupToLoon(group: Row, allGroups: Row[], nodeNames: string[], collectionNodeNames: Record<string, string[]>): string {
  const name = String(group.name ?? '')
  const type = String(group.type ?? 'select')
  const members = collectGroupMembers(group, allGroups, nodeNames, collectionNodeNames, nativePolicyName).join(', ')
  if (type === 'url-test' || type === 'fallback') {
    return `${name} = ${type}, ${members}, url=${healthCheckUrl(group.test_url)}, interval=${Number(group.interval ?? DEFAULT_HEALTH_CHECK.interval)}`
  }
  return `${name} = ${type === 'load-balance' ? 'load-balance' : 'select'}, ${members}`
}

function ruleToLoon(rule: Row, allGroups: Row[]): string | null {
  const type = String(rule.type ?? '')
  const target = resolveRowGroupName(String(rule.target_group_id ?? ''), allGroups, 'PROXY')
  if (type === 'MATCH') return `FINAL, ${target}`
  const resolution = resolveRuleForExport(type as RuleCompatibilityType, String(rule.payload ?? ''), 'loon')
  if (resolution.level === 'unsupported') return null
  const noResolve = rule.no_resolve && getRuleNoResolveHandling(type as RuleCompatibilityType, 'loon') === 'native' ? ', no-resolve' : ''
  return `${resolution.type}, ${resolution.payload}, ${target}${noResolve}`
}

export function generateLoon(
  nodes: Row[],
  groups: Row[],
  rules: Row[],
  remoteSets: Row[],
  collectionNodeNames: Record<string, string[]> = {},
  options: ClientGeneratorOptions = {},
): string {
  const dnsPolicy = options.dnsPolicy ?? DEFAULT_FAKE_IP_POLICY
  const { rules: orderedRules, finalRule } = splitOrderedRuleRows(rules)
  const validNodes: string[] = []
  const proxyLines: string[] = []
  for (const node of nodes) {
    const line = nodeToLoonProxy(node)
    if (line) { proxyLines.push(line); validNodes.push(String(node.name ?? '')) }
  }

  const lines: string[] = [
    '[General]',
    'ip-mode = v4-only',
    'ipv6-vif = off',
    'sni-sniffing = true',
    'udp-fallback-mode = REJECT',
    `geoip-url = ${GEOIP_MMDB_URL}`,
    `ipasn-url = ${ASN_MMDB_URL}`,
    `skip-proxy = ${LOCAL_PROXY_BYPASS_ENTRIES.join(', ')}`,
    `bypass-tun = ${TUN_EXCLUDED_ROUTE_ENTRIES.join(', ')}`,
    `dns-server = ${MAINLAND_DNS_BOOTSTRAP.join(', ')}`,
    `doh-server = ${MAINLAND_DOH_SERVERS.join(', ')}`,
    `real-ip = ${inlineRealIpDomains(dnsPolicy, 'loon', options.managedRealIpDomains).join(', ')}`,
    'allow-udp-proxy = true',
    'allow-wifi-access = false',
    'wifi-access-http-port = 7222',
    'wifi-access-socks5-port = 7221',
    'interface-mode = auto',
    'test-timeout = 5',
    'disconnect-on-policy-change = false',
    'switch-node-after-failure-times = 2',
    `proxy-test-url = ${healthCheckUrl()}`,
    'internet-test-url = http://connectivitycheck.gstatic.com/generate_204',
    '',
    '[Proxy]',
    ...proxyLines,
    '',
    '[Remote Proxy]',
    '',
    '[Remote Filter]',
    '',
    '[Proxy Group]',
    ...groups.filter(g => !isNativeOutletGroup(g)).map(g => groupToLoon(g, groups, validNodes, collectionNodeNames)),
    '',
    '[Rule]',
    ...orderedRules.map(r => ruleToLoon(r, groups)).filter((l): l is string => l !== null),
    finalRule ? ruleToLoon(finalRule, groups)! : `FINAL, ${defaultPolicy(groups)}`,
    '',
    '[Remote Rule]',
  ]

  for (const rs of sortRemoteRuleSetRows(remoteSets)) {
    if (!rs.enabled) continue
    const resolved = resolveRemoteRuleSetRowForExport(rs, 'loon', options.ruleSetConversionBaseUrl)
    if (!resolved || !isRuleSetFormatCompatible('loon', resolved.format)) continue
    const target = resolveRowGroupName(String(rs.target_group_id ?? ''), groups, 'PROXY')
    lines.push(`${resolved.url}, policy=${target}, tag=${String(rs.name ?? '')}, enabled=true`)
  }

  lines.push(
    '', '[Host]', '', '[Rewrite]', '', '[Script]', '', '[Plugin]', '',
    '[Mitm]', 'hostname=', 'ca-p12=', 'ca-passphrase=', 'skip-server-cert-verify=false', '',
  )
  return lines.join('\n')
}
