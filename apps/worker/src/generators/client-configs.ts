import * as yaml from 'js-yaml'
import {
  DEFAULT_HEALTH_CHECK,
  getRuleCompatibilityLevel,
  getRuleNoResolveHandling,
  isEgernTransportSupported,
  isRuleSetFormatCompatible,
  resolveRuleForExport,
} from '@uni-conf/shared'
import type { ProxyGroup, ProxyNode, ProxyRule, RemoteRuleSet } from '@uni-conf/types'
import { generateMihomoYaml } from './mihomo'
import { resolveRemoteRuleSetRowForExport } from './remote-rule-set-resolver'
import { DEFAULT_FAKE_IP_POLICY, inlineRealIpDomains } from './dns-policy'
import {
  anytlsFingerprint,
  ASN_MMDB_URL,
  asRecordObj,
  type ClientGeneratorOptions,
  collectGroupMembers,
  compactObject,
  configStringArray,
  defaultPolicy,
  encodeBase64Utf8,
  GEOIP_MMDB_URL,
  healthCheckUrl,
  isNativeOutletGroup,
  LOCAL_PROXY_BYPASS_ENTRIES,
  MAINLAND_DNS_BOOTSTRAP,
  MAINLAND_DOH_SERVERS,
  nativePolicyName,
  optionalBoolean,
  OVERSEAS_DOH_SERVERS,
  parseNodeRow,
  parseWireGuardAddresses,
  parseWireGuardReservedBytes,
  quoteIniValue,
  resolveRowGroupName,
  type Row,
  safeTag,
  sortRemoteRuleSetRows,
  splitOrderedRuleRows,
  TUN_EXCLUDED_ROUTE_ENTRIES,
} from './common'

type RuleCompatibilityType = Parameters<typeof getRuleCompatibilityLevel>[0]

const LOCAL_PROXY_BYPASS = LOCAL_PROXY_BYPASS_ENTRIES.join(', ')
const TUN_EXCLUDED_ROUTES = TUN_EXCLUDED_ROUTE_ENTRIES.join(', ')
const EGERN_BYPASS_TUNNEL_PROXY = [...new Set([...LOCAL_PROXY_BYPASS_ENTRIES, ...TUN_EXCLUDED_ROUTE_ENTRIES])]

export function generateStashYaml(
  nodes: ProxyNode[],
  groups: ProxyGroup[],
  rules: ProxyRule[],
  remoteSets: RemoteRuleSet[],
  collectionNodeNames: Record<string, string[]> = {},
  options: ClientGeneratorOptions = {},
): string {
  return generateMihomoYaml(nodes, groups, rules, remoteSets, collectionNodeNames, {
    ...options,
    ruleSetExportFormat: 'stash',
  })
}

export function generateSurge(
  nodes: Row[],
  groups: Row[],
  rules: Row[],
  remoteSets: Row[],
  collectionNodeNames: Record<string, string[]> = {},
  options: ClientGeneratorOptions = {},
): string {
  const dnsPolicy = options.dnsPolicy ?? DEFAULT_FAKE_IP_POLICY
  return buildIniConfig({
    client: 'surge',
    nodes,
    groups,
    rules,
    remoteSets,
    collectionNodeNames,
    ruleSetConversionBaseUrl: options.ruleSetConversionBaseUrl,
    general: [
      '[General]',
      'loglevel = notify',
      'ipv6 = false',
      `geoip-maxmind-url = ${GEOIP_MMDB_URL}`,
      'disable-geoip-db-auto-update = false',
      `skip-proxy = ${LOCAL_PROXY_BYPASS}`,
      'exclude-simple-hostnames = true',
      `tun-excluded-routes = ${TUN_EXCLUDED_ROUTES}`,
      `dns-server = ${MAINLAND_DNS_BOOTSTRAP.join(', ')}`,
      `encrypted-dns-server = ${MAINLAND_DOH_SERVERS.join(', ')}`,
      `always-real-ip = ${inlineRealIpDomains(dnsPolicy, 'surge', options.managedRealIpDomains).join(', ')}`,
      'hijack-dns = *:53',
      'udp-policy-not-supported-behaviour = REJECT',
      'allow-wifi-access = false',
      'wifi-access-http-port = 6152',
      'wifi-access-socks5-port = 6153',
      'internet-test-url = http://connectivitycheck.gstatic.com/generate_204',
      `proxy-test-url = ${healthCheckUrl()}`,
      'test-timeout = 5',
      '',
    ],
    proxySections: surgeAuxiliarySections(nodes),
    trailingSections: ['[URL Rewrite]', '[Header Rewrite]', '[Body Rewrite]', '[Map Local]', '[Script]', '[MITM]'],
  }).join('\n')
}

export function generateShadowrocket(
  nodes: Row[],
  groups: Row[],
  rules: Row[],
  remoteSets: Row[],
  collectionNodeNames: Record<string, string[]> = {},
  options: ClientGeneratorOptions = {},
): string {
  const dnsPolicy = options.dnsPolicy ?? DEFAULT_FAKE_IP_POLICY
  return buildIniConfig({
    client: 'shadowrocket',
    nodes,
    groups,
    rules,
    remoteSets,
    collectionNodeNames,
    ruleSetConversionBaseUrl: options.ruleSetConversionBaseUrl,
    general: [
      '[General]',
      'bypass-system = true',
      'ipv6 = false',
      'prefer-ipv6 = false',
      `skip-proxy = ${LOCAL_PROXY_BYPASS}`,
      `tun-excluded-routes = ${TUN_EXCLUDED_ROUTES}`,
      `dns-server = ${MAINLAND_DOH_SERVERS.join(', ')}`,
      `fallback-dns-server = ${OVERSEAS_DOH_SERVERS.map(server => `${server}#proxy`).join(', ')}`,
      'dns-fallback-system = false',
      `always-real-ip = ${inlineRealIpDomains(dnsPolicy, 'shadowrocket', options.managedRealIpDomains).join(', ')}`,
      'hijack-dns = *:53',
      'dns-direct-system = false',
      'icmp-auto-reply = true',
      'always-reject-url-rewrite = false',
      'private-ip-answer = true',
      'dns-direct-fallback-proxy = true',
      'udp-policy-not-supported-behaviour = REJECT',
      '',
    ],
    forceRemoteDns: true,
    trailingSections: ['[URL Rewrite]', '[Script]', '[MITM]'],
  }).join('\n')
}

export function generateQuantumultX(
  nodes: Row[],
  groups: Row[],
  rules: Row[],
  remoteSets: Row[],
  collectionNodeNames: Record<string, string[]> = {},
  options: ClientGeneratorOptions = {},
): string {
  const dnsPolicy = options.dnsPolicy ?? DEFAULT_FAKE_IP_POLICY
  const serialized = nodes
    .map(node => ({ node, line: nodeToQuantumultX(node) }))
    .filter((item): item is { node: Row; line: string } => item.line !== null)
  const nodeNames = serialized.map(item => String(item.node.name ?? '')).filter(Boolean)
  const { rules: orderedRules, finalRule } = splitOrderedRuleRows(rules)

  const lines: string[] = [
    '[general]',
    `server_check_url=${healthCheckUrl()}`,
    'server_check_timeout=5000',
    'network_check_url=http://connectivitycheck.gstatic.com/generate_204',
    'fallback_udp_policy=reject',
    'dns_reject_domain_behavior=no-error-no-answer',
    `excluded_routes=${TUN_EXCLUDED_ROUTES}`,
    'icmp_auto_reply=true',
    `dns_exclusion_list=${inlineRealIpDomains(dnsPolicy, 'quantumultx', options.managedRealIpDomains).join(', ')}`,
    '',
    '[dns]',
    'no-system',
    'no-ipv6',
    `doh-server = ${MAINLAND_DOH_SERVERS.join(', ')}`,
    '',
    '[policy]',
    ...groups.filter(g => !isNativeOutletGroup(g)).map(g => groupToQuantumultX(g, groups, nodeNames, collectionNodeNames)),
    '',
    '[server_remote]',
    '',
    '[filter_remote]',
  ]

  for (const rs of sortRemoteRuleSetRows(remoteSets)) {
    if (!rs.enabled) continue
    const resolved = resolveRemoteRuleSetRowForExport(rs, 'quantumultx', options.ruleSetConversionBaseUrl)
    if (!resolved || !isRuleSetFormatCompatible('quantumultx', resolved.format)) continue
    lines.push(`${resolved.url}, tag=${rs.name}, force-policy=${resolveRowGroupName(String(rs.target_group_id ?? ''), groups)}, enabled=true`)
  }

  lines.push(
    '', '[rewrite_remote]', '', '[server_local]',
    ...serialized.map(item => item.line),
    '', '[filter_local]',
    ...orderedRules.map(r => ruleToQuantumultX(r, groups)).filter((l): l is string => l !== null),
    finalRule ? ruleToQuantumultX(finalRule, groups)! : `FINAL,${defaultPolicy(groups)}`,
    '', '[rewrite_local]', '', '[task_local]', '', '[http_backend]', '', '[mitm]', '',
  )
  return lines.join('\n')
}

export function generateEgern(
  nodes: Row[],
  groups: Row[],
  rules: Row[],
  remoteSets: Row[],
  collectionNodeNames: Record<string, string[]> = {},
  options: ClientGeneratorOptions = {},
): string {
  const dnsPolicy = options.dnsPolicy ?? DEFAULT_FAKE_IP_POLICY
  const proxies = nodes.map(nodeToEgernProxy).filter((proxy): proxy is Row => proxy !== null)
  const nodeNames = proxies.map(entry => String(asRecordObj(Object.values(entry)[0]).name ?? '')).filter(Boolean)
  const { rules: orderedRules, finalRule } = splitOrderedRuleRows(rules)

  const remoteRules = sortRemoteRuleSetRows(remoteSets)
    .filter(rs => rs.enabled)
    .flatMap((rs) => {
      const resolved = resolveRemoteRuleSetRowForExport(rs, 'egern', options.ruleSetConversionBaseUrl)
      if (!resolved || !isRuleSetFormatCompatible('egern', resolved.format)) return []
      return [{
        rule_set: {
          match: resolved.url,
          policy: resolveRowGroupName(String(rs.target_group_id ?? ''), groups),
          update_interval: Number(rs.update_interval ?? 24) * 3600,
        },
      }]
    })
  const localRules = orderedRules.map(r => ruleToEgern(r, groups)).filter((r): r is Row => Boolean(r))
  const autoUpdateUrl = options.ruleSetConversionBaseUrl?.replace(/\/rules\/?$/, '/egern.yaml')

  return yaml.dump({
    ...(autoUpdateUrl ? { auto_update: { url: autoUpdateUrl, interval: 86400 } } : {}),
    ipv6: false,
    http_port: 3080,
    socks_port: 3090,
    allow_external_connections: false,
    vif_only: false,
    close_connections_on_policy_change: false,
    bypass_tunnel_proxy: EGERN_BYPASS_TUNNEL_PROXY,
    real_ip_domains: inlineRealIpDomains(dnsPolicy, 'egern', options.managedRealIpDomains),
    hide_vpn_icon: false,
    hijack_dns: ['*'],
    geoip_db_url: GEOIP_MMDB_URL,
    asn_db_url: ASN_MMDB_URL,
    proxy_latency_test_url: healthCheckUrl(),
    direct_latency_test_url: 'http://connectivitycheck.gstatic.com/generate_204',
    compat_route: false,
    include_all_networks: false,
    include_apns: false,
    include_cellular_services: false,
    include_local_networks: false,
    vif_excluded_routes: TUN_EXCLUDED_ROUTE_ENTRIES,
    dns: {
      bootstrap: [...MAINLAND_DNS_BOOTSTRAP],
      proxy_nameservers: [...MAINLAND_DOH_SERVERS],
      upstreams: { mainland: [...MAINLAND_DOH_SERVERS] },
      forward: [{ domain_wildcard: { match: '*', value: 'mainland' } }],
    },
    proxies,
    policy_groups: groups.filter(g => !isNativeOutletGroup(g)).map(g => groupToEgern(g, groups, nodeNames, collectionNodeNames)),
    rules: [...localRules, ...remoteRules, finalRule ? ruleToEgern(finalRule, groups)! : { default: { policy: defaultPolicy(groups) } }],
  }, { lineWidth: -1, noRefs: true })
}

function buildIniConfig({
  client,
  nodes,
  groups,
  rules,
  remoteSets,
  collectionNodeNames,
  ruleSetConversionBaseUrl,
  general,
  proxySections = [],
  trailingSections = [],
  forceRemoteDns = false,
}: {
  client: 'surge' | 'shadowrocket'
  nodes: Row[]
  groups: Row[]
  rules: Row[]
  remoteSets: Row[]
  collectionNodeNames: Record<string, string[]>
  ruleSetConversionBaseUrl?: string
  general: string[]
  proxySections?: string[]
  trailingSections?: string[]
  forceRemoteDns?: boolean
}): string[] {
  const validNodes: string[] = []
  const { rules: orderedRules, finalRule } = splitOrderedRuleRows(rules)
  const lines: string[] = [...general, '[Proxy]']
  for (const node of nodes) {
    const line = client === 'surge' ? nodeToSurgeProxy(node) : nodeToShadowrocketProxy(node)
    if (line) { lines.push(line); validNodes.push(String(node.name ?? '')) }
  }
  if (proxySections.length > 0) lines.push('', ...proxySections)
  lines.push(
    '', '[Proxy Group]',
    ...groups.filter(g => !isNativeOutletGroup(g)).map(g => groupToIni(g, groups, validNodes, collectionNodeNames)),
    '', '[Rule]',
    ...orderedRules.map(r => ruleToIni(r, groups, client, forceRemoteDns)).filter((l): l is string => l !== null),
  )
  for (const rs of sortRemoteRuleSetRows(remoteSets)) {
    if (!rs.enabled) continue
    const resolved = resolveRemoteRuleSetRowForExport(rs, client, ruleSetConversionBaseUrl)
    if (!resolved || !isRuleSetFormatCompatible(client, resolved.format)) continue
    lines.push(`RULE-SET,${resolved.url},${resolveRowGroupName(String(rs.target_group_id ?? ''), groups)}`)
  }
  lines.push(finalRule ? ruleToIni(finalRule, groups, client, forceRemoteDns)! : `FINAL,${defaultPolicy(groups)}`, '', '[Host]')
  for (const section of trailingSections) lines.push('', section)
  lines.push('')
  return lines
}

// ─── Surge Proxy Serialization ────────────────────────────────────────────────

function nodeToSurgeProxy(node: Row): string | null {
  const info = parseNodeRow(node)
  const { name, server, port, protocol, parsed, extra, password, username, uuid } = info
  if (!name || !server || !port) return null

  const prefix = `${name} = ${protocol}, ${server}, ${port}`
  let line: string | null = null
  switch (protocol) {
    case 'ss': {
      const fields = [`encrypt-method=${String(extra.cipher ?? extra.method ?? 'aes-256-gcm')}`, `password=${password}`]
      if (extra.udp !== undefined) fields.push(`udp-relay=${Boolean(extra.udp)}`)
      const obfs = String(extra.obfs ?? '')
      if (obfs === 'http' || obfs === 'tls') {
        fields.push(`obfs=${obfs}`)
        if (extra.obfsHost ?? extra.obfsParam) fields.push(`obfs-host=${String(extra.obfsHost ?? extra.obfsParam)}`)
      }
      line = `${prefix}, ${fields.join(', ')}`
      break
    }
    case 'vmess': {
      const fields = [`username=${uuid}`, ...surgeWebSocketFields(parsed, extra)]
      if (parsed.tls) fields.push('tls=true', ...surgeTlsFields(parsed, extra))
      const method = String(extra.cipher ?? '')
      if (['chacha20-ietf-poly1305', 'aes-128-gcm'].includes(method)) fields.push(`encrypt-method=${method}`)
      line = `${prefix}, ${fields.join(', ')}`
      break
    }
    case 'trojan':
      line = `${prefix}, ${[`password=${password}`, ...surgeWebSocketFields(parsed, extra), ...surgeTlsFields(parsed, extra)].join(', ')}`
      break
    case 'anytls':
      line = `${prefix}, ${[`password=${password}`, ...surgeTlsFields(parsed, extra), ...(extra.reuse !== undefined ? [`reuse=${Boolean(extra.reuse)}`] : [])].join(', ')}`
      break
    case 'hysteria2': {
      const fields = [`password=${password || String(extra.auth ?? '')}`, ...surgeTlsFields(parsed, extra)]
      if (extra.downMbps) fields.push(`download-bandwidth=${Number(extra.downMbps)}`)
      if (extra.ports ?? extra.portHopping) fields.push(`port-hopping=${String(extra.ports ?? extra.portHopping)}`)
      if (extra.portHoppingInterval !== undefined) fields.push(`port-hopping-interval=${Number(extra.portHoppingInterval)}`)
      if (extra.obfs === 'salamander' && extra.obfsPassword) fields.push(`salamander-password=${String(extra.obfsPassword)}`)
      line = `${prefix}, ${fields.join(', ')}`
      break
    }
    case 'ssh': {
      const user = username || String(extra.user ?? '')
      const privateKey = extra.privateKey ?? extra['private-key']
      if (!user || (!password && !privateKey)) return null
      const fields = [`username=${user}`, password ? `password=${password}` : `private-key=${surgeKeyName('ssh', node)}`]
      const hostKeys = configStringArray(extra.hostKeys ?? extra['host-key'])
      if (hostKeys.length > 0) fields.push(`server-fingerprint=${quoteIniValue(hostKeys.join(','))}`)
      if (extra.idleTimeout !== undefined) fields.push(`idle-timeout=${Number(extra.idleTimeout)}`)
      line = `${prefix}, ${fields.join(', ')}`
      break
    }
    case 'wireguard':
      if (surgeWireGuardSectionLines(node, extra).length === 0) return null
      line = `${name} = wireguard, section-name=${surgeKeyName('wg', node)}`
      break
    case 'snell': {
      const psk = String(extra.psk ?? password)
      if (!psk) return null
      const fields = [`psk=${psk}`, `version=${Number(extra.version ?? 4)}`]
      if (extra.reuse !== undefined) fields.push(`reuse=${Boolean(extra.reuse)}`)
      if (String(extra.obfs ?? '') === 'http') {
        fields.push('obfs=http')
        if (extra.obfsHost) fields.push(`obfs-host=${String(extra.obfsHost)}`)
      }
      line = `${name} = snell, ${server}, ${port}, ${fields.join(', ')}`
      break
    }
    case 'trusttunnel':
      if (!username || !password) return null
      line = `${name} = trust-tunnel, ${server}, ${port}, ${[`username=${username}`, `password=${password}`, ...surgeTlsFields(parsed, extra)].join(', ')}`
      break
    case 'http':
    case 'https':
    case 'socks5': {
      const fields = username || password ? [username, password] : []
      if (protocol === 'https') fields.push(...surgeTlsFields(parsed, extra))
      if (protocol === 'socks5' && extra.udp !== undefined) fields.push(`udp-relay=${Boolean(extra.udp)}`)
      line = `${prefix}${fields.length > 0 ? `, ${fields.join(', ')}` : ''}`
      break
    }
  }
  return line && extra.blockQuic !== undefined ? `${line}, block-quic=${extra.blockQuic ? 'on' : 'off'}` : line
}

function surgeWebSocketFields(parsed: Row, extra: Row): string[] {
  if (String(parsed.network ?? 'tcp') !== 'ws') return []
  const fields = ['ws=true']
  const path = String(parsed.wsPath ?? extra.wsPath ?? '')
  if (path) fields.push(`ws-path=${path}`)
  const serialized = Object.entries(asRecordObj(parsed.wsHeaders))
    .filter(([, value]) => typeof value === 'string' && value)
    .map(([key, value]) => `${key}:${String(value)}`)
    .join(';')
  if (serialized) fields.push(`ws-headers=${serialized}`)
  return fields
}

function surgeTlsFields(parsed: Row, extra: Row): string[] {
  const fields: string[] = []
  if (parsed.sni) fields.push(`sni=${String(parsed.sni)}`)
  if (parsed.skipCertVerify) fields.push('skip-cert-verify=true')
  const alpn = Array.isArray(extra.alpn) ? extra.alpn.map(String).filter(Boolean) : []
  if (alpn.length === 1) fields.push(`alpn=${alpn[0]}`)
  return fields
}

function surgeAuxiliarySections(nodes: Row[]): string[] {
  const lines: string[] = []
  const sshKeys: string[] = []
  for (const node of nodes) {
    const { protocol, parsed, extra } = parseNodeRow(node)
    if (protocol === 'wireguard') {
      const section = surgeWireGuardSectionLines(node, extra)
      if (section.length > 0) { if (lines.length > 0) lines.push(''); lines.push(...section) }
    } else if (protocol === 'ssh' && !parsed.password) {
      const privateKey = String(extra.privateKey ?? extra['private-key'] ?? '')
      if (privateKey) sshKeys.push(`${surgeKeyName('ssh', node)} = type=openssh-private-key, base64=${encodeBase64Utf8(privateKey)}`)
    }
  }
  if (sshKeys.length > 0) { if (lines.length > 0) lines.push(''); lines.push('[Keystore]', ...sshKeys) }
  return lines
}

function surgeWireGuardSectionLines(node: Row, extra: Row): string[] {
  const privateKey = String(extra.privateKey ?? extra['private-key'] ?? '')
  const publicKey = String(extra.publicKey ?? extra['public-key'] ?? '')
  const { ipv4, ipv6 } = parseWireGuardAddresses(extra)
  if (!privateKey || !publicKey || (!ipv4 && !ipv6)) return []
  const allowedIps = configStringArray(extra.allowedIPs ?? extra.allowedIps ?? extra.allowed_ips)
  const peerFields = [
    `public-key = ${publicKey}`,
    `allowed-ips = ${quoteIniValue(allowedIps.join(', ') || '0.0.0.0/0')}`,
    `endpoint = ${String(node.server ?? '')}:${Number(node.port ?? 0)}`,
  ]
  if (extra.presharedKey ?? extra['pre-shared-key']) peerFields.push(`preshared-key = ${String(extra.presharedKey ?? extra['pre-shared-key'])}`)
  if (extra.keepalive !== undefined) peerFields.push(`keepalive = ${Number(extra.keepalive)}`)
  const reserved = parseWireGuardReservedBytes(extra.reserved)
  if (reserved) peerFields.push(`client-id = ${reserved.join('/')}`)
  const lines = [`[WireGuard ${surgeKeyName('wg', node)}]`, `private-key = ${privateKey}`]
  if (ipv4) lines.push(`self-ip = ${ipv4}`)
  if (ipv6) lines.push(`self-ip-v6 = ${ipv6}`)
  const dns = configStringArray(extra.dns)
  if (dns.length > 0) lines.push(`dns-server = ${dns.join(', ')}`)
  if (extra.mtu !== undefined) lines.push(`mtu = ${Number(extra.mtu)}`)
  lines.push(`peer = (${peerFields.join(', ')})`)
  return lines
}

const surgeKeyName = (prefix: string, node: Row) => `${prefix}_${safeTag(String(node.id ?? node.name ?? 'node'))}`

// ─── Shadowrocket Proxy Serialization ─────────────────────────────────────────

function nodeToShadowrocketProxy(node: Row): string | null {
  const { name, server, port, protocol, parsed, extra, password, username, uuid } = parseNodeRow(node)
  if (!name || !server || !port) return null
  const prefix = `${name} = ${protocol}, ${server}, ${port}`

  switch (protocol) {
    case 'ss':
      return `${prefix}, encrypt-method=${String(extra.cipher ?? extra.method ?? 'aes-256-gcm')}, password=${password}`
    case 'ssr': {
      const fields = [
        `method=${String(extra.cipher ?? extra.method ?? 'aes-256-cfb')}`,
        `password=${password}`,
        `protocol=${String(extra.protocol ?? 'origin')}`,
        `obfs=${String(extra.obfs ?? 'plain')}`,
      ]
      if (extra.protocolParam) fields.push(`protocol-param=${String(extra.protocolParam)}`)
      if (extra.obfsParam) fields.push(`obfs-param=${String(extra.obfsParam)}`)
      return `${prefix}, ${fields.join(', ')}`
    }
    case 'vmess':
      return `${prefix}, username=${uuid}${parsed.tls ? ', tls=true' : ''}${parsed.sni ? `, sni=${parsed.sni}` : ''}`
    case 'vless': {
      if (!uuid) return null
      const fields = [`password=${uuid}`]
      if (parsed.tls) fields.push('tls=true')
      if (String(parsed.network ?? 'tcp') === 'ws') {
        fields.push('obfs=websocket')
        const host = wsHostOrSni(parsed)
        if (host) fields.push(`obfs-host=${host}`)
        const path = String(parsed.wsPath ?? extra.wsPath ?? '')
        if (path) fields.push(`obfs-uri=${path}`)
      }
      if (parsed.sni) fields.push(`peer=${String(parsed.sni)}`)
      if (parsed.skipCertVerify) fields.push('allowInsecure=1')
      if (extra.flow) fields.push(`flow=${String(extra.flow)}`)
      if (extra.realityPublicKey ?? extra.publicKey ?? extra.pbk) fields.push(`public-key=${String(extra.realityPublicKey ?? extra.publicKey ?? extra.pbk)}`)
      if (extra.realityShortId ?? extra.shortId ?? extra.sid) fields.push(`short-id=${String(extra.realityShortId ?? extra.shortId ?? extra.sid)}`)
      return `${prefix}, ${fields.join(', ')}`
    }
    case 'trojan':
      return `${prefix}, password=${password}${parsed.sni ? `, sni=${parsed.sni}` : ''}`
    case 'anytls': {
      const fp = anytlsFingerprint(extra)
      return `${prefix}, password=${password}${parsed.sni ? `, sni=${parsed.sni}` : ''}${fp ? `, client-fingerprint=${fp}` : ''}${extra.udp !== undefined ? `, udp-relay=${Boolean(extra.udp)}` : ''}${Array.isArray(extra.alpn) ? `, alpn=${extra.alpn.map(String).join('|')}` : ''}`
    }
    case 'hysteria':
    case 'hysteria2': {
      const auth = String(parsed.password ?? extra.auth ?? extra.authStr ?? '')
      if (!auth) return null
      const fields = [`auth=${auth}`]
      if (extra.obfsPassword) fields.push(`obfsParam=${String(extra.obfsPassword)}`)
      if (protocol === 'hysteria' && extra.protocol) fields.push(`protocol=${String(extra.protocol)}`)
      if (extra.udp !== undefined) fields.push(`udp=${extra.udp ? 1 : 0}`)
      if (parsed.sni) fields.push(`peer=${String(parsed.sni)}`)
      if (parsed.skipCertVerify) fields.push('insecure=1')
      const alpn = configStringArray(extra.alpn)
      if (alpn.length > 0) fields.push(`alpn=${alpn.join('|')}`)
      if (extra.upMbps !== undefined) fields.push(`upmbps=${Number(extra.upMbps)}`)
      if (extra.downMbps !== undefined) fields.push(`downmbps=${Number(extra.downMbps)}`)
      return `${prefix}, ${fields.join(', ')}`
    }
    case 'tuic':
    case 'juicity': {
      if (!uuid || !password) return null
      const fields = [`user=${uuid}`, `password=${password}`, `udp=${extra.udp === false ? 0 : 1}`]
      if (parsed.sni) fields.push(`peer=${String(parsed.sni)}`)
      if (parsed.skipCertVerify) fields.push('insecure=1')
      fields.push(`alpn=${configStringArray(extra.alpn)[0] ?? 'h3'}`)
      return `${prefix}, ${fields.join(', ')}`
    }
    case 'wireguard': {
      const privateKey = String(extra.privateKey ?? extra['private-key'] ?? '')
      const publicKey = String(extra.publicKey ?? extra['public-key'] ?? '')
      const { addresses } = parseWireGuardAddresses(extra)
      if (!privateKey || !publicKey || addresses.length === 0) return null
      const fields = [`privateKey=${privateKey}`, `publicKey=${publicKey}`, `ip=${addresses.join('|')}`, `udp=${extra.udp === false ? 0 : 1}`]
      if (extra.presharedKey ?? extra['pre-shared-key']) fields.push(`presharedKey=${String(extra.presharedKey ?? extra['pre-shared-key'])}`)
      const dns = configStringArray(extra.dns)
      if (dns.length > 0) fields.push(`dns=${dns.join('|')}`)
      if (extra.mtu !== undefined) fields.push(`mtu=${Number(extra.mtu)}`)
      if (extra.keepalive !== undefined) fields.push(`keepalive=${Number(extra.keepalive)}`)
      const reserved = parseWireGuardReservedBytes(extra.reserved)
      if (reserved) fields.push(`reserved=${reserved.join('/')}`)
      return `${prefix}, ${fields.join(', ')}`
    }
    case 'ssh': {
      const user = username || String(extra.user ?? '')
      const privateKey = extra.privateKey ?? extra['private-key']
      if (!user || (!password && !privateKey)) return null
      const fields = [`user=${user}`]
      if (password) fields.push(`password=${password}`)
      if (privateKey) fields.push(`private-key=${quoteIniValue(String(privateKey))}`)
      return `${prefix}, ${fields.join(', ')}`
    }
    case 'snell': {
      const psk = String(extra.psk ?? password)
      if (!psk) return null
      const fields = [`password=${psk}`, `version=${Number(extra.version ?? 4)}`, `udp=${extra.udp === false ? 0 : 1}`]
      if (extra.obfs) fields.push(`obfs=${String(extra.obfs)}`)
      if (extra.obfsHost) fields.push(`obfs-host=${String(extra.obfsHost)}`)
      return `${prefix}, ${fields.join(', ')}`
    }
    case 'mieru': {
      const pass = String(parsed.password ?? extra.password ?? '')
      if (!username || !pass) return null
      return `${prefix}, username=${username}, password=${pass}, transport=${String(extra.transport ?? 'TCP').toUpperCase()}, multiplexing=${String(extra.multiplexing ?? 'MULTIPLEXING_LOW')}`
    }
    case 'http':
    case 'https':
      return `${name} = http, ${server}, ${port}${protocol === 'https' || parsed.tls ? ', tls=true' : ''}`
    case 'socks5':
      return `${prefix}`
    default:
      return null
  }
}

// ─── Quantumult X Proxy Serialization ─────────────────────────────────────────

function nodeToQuantumultX(node: Row): string | null {
  const { name, server, port, protocol, parsed, extra, password, username, uuid } = parseNodeRow(node)
  if (!name || !server || !port) return null

  const endpoint = `${server}:${port}`
  const udpRelay = `udp-relay=${Boolean(extra.udp ?? true)}`
  const tag = `tag=${name}`

  if (protocol === 'ss' || protocol === 'ssr') {
    const fields = [`shadowsocks=${endpoint}`, `method=${String(extra.cipher ?? extra.method ?? 'aes-256-gcm')}`, `password=${password}`]
    if (protocol === 'ssr') {
      fields.push(`ssr-protocol=${String(extra.protocol ?? 'origin')}`, `obfs=${String(extra.obfs ?? 'plain')}`)
      if (extra.protocolParam) fields.push(`ssr-protocol-param=${String(extra.protocolParam)}`)
      if (extra.obfsParam) fields.push(`obfs-host=${String(extra.obfsParam)}`)
    }
    return [...fields, udpRelay, tag].join(', ')
  }
  if (protocol === 'vmess' || protocol === 'vless') {
    const network = String(parsed.network ?? 'tcp')
    const tls = Boolean(parsed.tls)
    const transport: string[] = []
    if (network === 'ws') {
      transport.push(`obfs=${tls ? 'wss' : 'ws'}`)
      const host = wsHostOrSni(parsed)
      if (host) transport.push(`obfs-host=${host}`)
      const path = String(parsed.wsPath ?? extra.wsPath ?? '')
      if (path) transport.push(`obfs-uri=${path}`)
    } else if (tls) {
      transport.push('obfs=over-tls')
      if (parsed.sni) transport.push(`obfs-host=${String(parsed.sni)}`)
    }
    transport.push(...qxRealityFields(extra))
    if (tls || network === 'ws') transport.push(`tls-verification=${!parsed.skipCertVerify}`)
    return [`${protocol}=${endpoint}`, `method=${protocol === 'vless' ? 'none' : String(extra.cipher ?? 'none')}`, `password=${uuid}`, ...transport, udpRelay, tag].join(', ')
  }
  if (protocol === 'trojan' || protocol === 'anytls') {
    return [`${protocol}=${endpoint}`, `password=${password}`, 'over-tls=true', ...qxTlsFields(parsed, extra), udpRelay, tag].join(', ')
  }
  if (protocol === 'http' || protocol === 'https' || protocol === 'socks5') {
    const fields = [`${protocol === 'socks5' ? 'socks5' : 'http'}=${endpoint}`]
    if (username) fields.push(`username=${username}`)
    if (password) fields.push(`password=${password}`)
    if (protocol === 'https' || parsed.tls) fields.push('over-tls=true', ...qxTlsFields(parsed, extra))
    return [...fields, udpRelay, tag].join(', ')
  }
  return null
}

function qxTlsFields(parsed: Row, extra: Row): string[] {
  return [
    ...(parsed.sni ? [`tls-host=${String(parsed.sni)}`] : []),
    ...qxRealityFields(extra),
    `tls-verification=${!parsed.skipCertVerify}`,
  ]
}

function qxRealityFields(extra: Row): string[] {
  const fields: string[] = []
  if (extra.realityPublicKey ?? extra.publicKey ?? extra.pbk) fields.push(`reality-base64-pubkey=${String(extra.realityPublicKey ?? extra.publicKey ?? extra.pbk)}`)
  if (extra.realityShortId ?? extra.shortId ?? extra.sid) fields.push(`reality-hex-shortid=${String(extra.realityShortId ?? extra.shortId ?? extra.sid)}`)
  if (extra.flow) fields.push(`vless-flow=${String(extra.flow)}`)
  return fields
}

function wsHostOrSni(parsed: Row): string {
  const headers = asRecordObj(parsed.wsHeaders)
  return String(headers.Host ?? headers.host ?? parsed.sni ?? '')
}

// ─── Groups & Rules ───────────────────────────────────────────────────────────

function groupToIni(group: Row, groups: Row[], nodeNames: string[], collectionNodeNames: Record<string, string[]>): string {
  const name = String(group.name ?? '')
  const type = String(group.type ?? 'select')
  const members = collectGroupMembers(group, groups, nodeNames, collectionNodeNames, nativePolicyName).join(', ')
  if (type === 'url-test' || type === 'fallback') {
    return `${name} = ${type}, ${members}, url=${healthCheckUrl(group.test_url)}, interval=${group.interval ?? DEFAULT_HEALTH_CHECK.interval}`
  }
  return `${name} = ${type === 'load-balance' ? 'load-balance' : 'select'}, ${members}`
}

function groupToQuantumultX(group: Row, groups: Row[], nodeNames: string[], collectionNodeNames: Record<string, string[]>): string {
  const name = String(group.name ?? '')
  const type = String(group.type ?? 'select')
  const members = collectGroupMembers(group, groups, nodeNames, collectionNodeNames, nativePolicyName).join(',')
  if (type === 'url-test') return `url-latency-benchmark=${name}, ${members}, check-interval=${group.interval ?? DEFAULT_HEALTH_CHECK.interval}`
  const qxType = type === 'fallback' ? 'available' : type === 'load-balance' ? 'round-robin' : 'static'
  return `${qxType}=${name}, ${members}`
}

function groupToEgern(group: Row, groups: Row[], nodeNames: string[], collectionNodeNames: Record<string, string[]>): Row {
  const type = String(group.type ?? 'select')
  const nativeType = type === 'url-test' ? 'auto_test' : type === 'load-balance' ? 'load_balance' : type
  return {
    [nativeType]: compactObject({
      name: String(group.name ?? ''),
      policies: collectGroupMembers(group, groups, nodeNames, collectionNodeNames, nativePolicyName),
      latency_test_url: healthCheckUrl(group.test_url),
      interval: ['auto_test', 'fallback', 'load_balance'].includes(nativeType) ? Number(group.interval ?? DEFAULT_HEALTH_CHECK.interval) : undefined,
      tolerance: nativeType === 'auto_test' && group.tolerance !== undefined ? Number(group.tolerance) : undefined,
    }),
  }
}

function ruleToIni(rule: Row, groups: Row[], client: 'surge' | 'shadowrocket', forceRemoteDns = false): string | null {
  const type = String(rule.type ?? '')
  const targetGroupId = String(rule.target_group_id ?? '')
  const target = resolveRowGroupName(targetGroupId, groups)
  if (type === 'MATCH') return `FINAL,${target}`
  const resolution = resolveRuleForExport(type as RuleCompatibilityType, String(rule.payload ?? ''), client)
  if (resolution.level === 'unsupported') return null
  const noResolve = rule.no_resolve && getRuleNoResolveHandling(type as RuleCompatibilityType, client) === 'native' ? ',no-resolve' : ''
  const targetGroupType = String(groups.find(g => String(g.id) === targetGroupId)?.type ?? '')
  const remoteDns = forceRemoteDns && client === 'shadowrocket'
    && ['DOMAIN', 'DOMAIN-SUFFIX', 'DOMAIN-KEYWORD', 'DOMAIN-REGEX'].includes(resolution.type)
    && !['direct', 'reject'].includes(targetGroupType)
    ? ',force-remote-dns'
    : ''
  return `${resolution.type},${resolution.payload},${target}${noResolve}${remoteDns}`
}

function ruleToQuantumultX(rule: Row, groups: Row[]): string | null {
  const type = String(rule.type ?? '')
  const target = resolveRowGroupName(String(rule.target_group_id ?? ''), groups)
  if (type === 'MATCH') return `FINAL,${target}`
  const resolution = resolveRuleForExport(type as RuleCompatibilityType, String(rule.payload ?? ''), 'quantumultx')
  return resolution.level === 'unsupported' ? null : `${resolution.type},${resolution.payload},${target}`
}

const EGERN_RULE_TYPE_MAP: Record<string, string> = {
  DOMAIN: 'domain', 'DOMAIN-SUFFIX': 'domain_suffix', 'DOMAIN-KEYWORD': 'domain_keyword',
  'DOMAIN-REGEX': 'domain_regex', 'IP-CIDR': 'ip_cidr', 'IP-CIDR6': 'ip_cidr6',
  'IP-ASN': 'asn', GEOIP: 'geoip', PORT: 'dest_port', PROTOCOL: 'protocol',
  NETWORK: 'protocol', 'RULE-SET': 'rule_set', MATCH: 'default',
}

function ruleToEgern(rule: Row, groups: Row[]): Row | null {
  const sourceType = String(rule.type ?? '')
  const policy = resolveRowGroupName(String(rule.target_group_id ?? ''), groups)
  const resolution = resolveRuleForExport(sourceType as RuleCompatibilityType, String(rule.payload ?? ''), 'egern')
  if (resolution.level === 'unsupported') return null
  const key = EGERN_RULE_TYPE_MAP[resolution.type]
  if (!key) return null
  if (resolution.type === 'MATCH') return { default: { policy } }
  return {
    [key]: {
      match: resolution.payload,
      policy,
      ...(getRuleNoResolveHandling(sourceType as RuleCompatibilityType, 'egern') === 'native' && rule.no_resolve ? { no_resolve: true } : {}),
    },
  }
}

// ─── Egern Proxy Serialization ────────────────────────────────────────────────

function nodeToEgernProxy(node: Row): Row | null {
  const { name, server, port, protocol, parsed, extra, password, username, uuid } = parseNodeRow(node)
  if (!name || !server || !port || !isEgernTransportSupported(protocol, parsed.network)) return null

  const common = { name, server, port }
  const tfo = optionalBoolean(extra.fastOpen)
  const udpRelay = optionalBoolean(extra.udp)
  const skipTls = optionalBoolean(parsed.skipCertVerify)
  const fpSha256 = extra.fingerprintSha256 ?? extra.fingerprint_sha256
  const wrap = (type: string, body: Row): Row => ({
    [type]: compactObject({
      ...body,
      block_quic: !['http', 'https'].includes(protocol) ? extra.blockQuic : undefined,
    }),
  })

  switch (protocol) {
    case 'ss':
      return wrap('shadowsocks', {
        ...common, method: extra.cipher ?? extra.method ?? 'aes-256-gcm', password, tfo, udp_relay: udpRelay,
        obfs: ['http', 'tls'].includes(String(extra.obfs ?? '')) ? extra.obfs : undefined,
        obfs_host: extra.obfsHost ?? extra.obfsParam, obfs_uri: extra.obfsUri,
      })
    case 'vmess': {
      const sec = String(extra.cipher ?? 'auto')
      return wrap('vmess', {
        ...common, user_id: uuid, security: ['auto', 'aes-128-gcm', 'chacha20-poly1305', 'none', 'zero'].includes(sec) ? sec : 'auto',
        legacy: optionalBoolean(extra.legacy), tfo, udp_relay: udpRelay, transport: egernVmessTransport(parsed, extra),
      })
    }
    case 'vless':
      return wrap('vless', { ...common, user_id: uuid, flow: extra.flow, tfo, udp_relay: udpRelay, transport: egernVmessTransport(parsed, extra) })
    case 'trojan': {
      const headers = asRecordObj(parsed.wsHeaders)
      const wsHost = headers.Host ?? headers.host
      const websocket = String(parsed.network ?? 'tcp') === 'ws'
        ? compactObject({ path: parsed.wsPath ?? extra.wsPath ?? '/', host: wsHost ? String(wsHost) : undefined })
        : undefined
      return wrap('trojan', { ...common, password, sni: parsed.sni, skip_tls_verify: skipTls, tfo, udp_relay: udpRelay, websocket })
    }
    case 'anytls':
      return wrap('anytls', { ...common, password, sni: parsed.sni, tfo, udp_relay: udpRelay, skip_tls_verify: skipTls, fingerprint_sha256: fpSha256 })
    case 'hysteria2':
      return wrap('hysteria2', {
        ...common, auth: password || extra.auth, sni: parsed.sni, obfs: extra.obfs, obfs_password: extra.obfsPassword,
        skip_tls_verify: skipTls, fingerprint_sha256: fpSha256,
        port_hopping: extra.ports ?? extra.portHopping, port_hopping_interval: extra.portHoppingInterval, bandwidth: extra.upMbps,
      })
    case 'tuic':
      return wrap('tuic', {
        ...common, uuid, password, udp_relay_mode: extra.udpRelayMode ?? extra.udp_relay_mode,
        alpn: Array.isArray(extra.alpn) ? extra.alpn.map(String).filter(Boolean) : undefined,
        sni: parsed.sni, skip_tls_verify: skipTls, fingerprint_sha256: fpSha256,
        port_hopping: extra.ports ?? extra.portHopping, port_hopping_interval: extra.portHoppingInterval,
      })
    case 'http':
    case 'https': {
      const nativeType = protocol === 'https' || parsed.tls ? 'https' : 'http'
      return wrap(nativeType, {
        ...common, username: username || undefined, password: password || undefined,
        sni: nativeType === 'https' ? parsed.sni : undefined,
        skip_tls_verify: nativeType === 'https' ? skipTls : undefined, tfo,
      })
    }
    case 'socks5':
      return wrap(parsed.tls ? 'socks5_tls' : 'socks5', {
        ...common, username: username || undefined, password: password || undefined,
        sni: parsed.tls ? parsed.sni : undefined, skip_tls_verify: parsed.tls ? skipTls : undefined, tfo, udp_relay: udpRelay,
      })
    case 'ssh':
      return wrap('ssh', {
        ...common, username: username || extra.user, password: password || undefined,
        private_key: extra.privateKey ?? extra.private_key,
        host_keys: Array.isArray(extra.hostKeys) ? extra.hostKeys.map(String) : undefined, tfo,
      })
    case 'wireguard': {
      const localAddress = String(extra.ip ?? extra.localAddress ?? '')
      return wrap('wireguard', {
        ...common, private_key: extra.privateKey ?? extra['private-key'], peer_public_key: extra.publicKey ?? extra['public-key'],
        preshared_key: extra.presharedKey ?? extra['pre-shared-key'],
        local_ipv4: localAddress.includes(':') ? undefined : localAddress || undefined,
        local_ipv6: localAddress.includes(':') ? localAddress : undefined,
        reserved: parseWireGuardReservedBytes(extra.reserved), mtu: extra.mtu, keepalive: extra.keepalive,
      })
    }
    case 'snell': {
      const psk = String(extra.psk ?? password)
      return psk ? wrap('snell', { ...common, psk, version: Number(extra.version ?? 4), udp_relay: udpRelay, reuse: optionalBoolean(extra.reuse), obfs: extra.obfs, obfs_host: extra.obfsHost, tfo }) : null
    }
    default:
      return null
  }
}

function egernVmessTransport(parsed: Row, extra: Row): Row | undefined {
  const network = String(parsed.network ?? 'tcp')
  const tls = Boolean(parsed.tls)
  const publicKey = extra.publicKey ?? extra.realityPublicKey
  const tlsFields = compactObject({
    sni: parsed.sni,
    skip_tls_verify: optionalBoolean(parsed.skipCertVerify),
    fingerprint_sha256: extra.fingerprintSha256 ?? extra.fingerprint_sha256,
    reality: publicKey ? compactObject({ public_key: publicKey, short_id: extra.shortId ?? extra.realityShortId }) : undefined,
  })
  const headers = asRecordObj(parsed.wsHeaders)
  const wsHeaders = Object.keys(headers).length > 0 ? headers : undefined
  if (network === 'tcp') return tls ? { tls: tlsFields } : undefined
  if (network === 'ws') return { [tls ? 'wss' : 'ws']: compactObject({ path: parsed.wsPath ?? extra.wsPath ?? '/', headers: wsHeaders, ...tlsFields }) }
  if (network === 'http' || network === 'h2') {
    return {
      [network === 'http' ? 'http1' : 'http2']: compactObject({
        method: extra.httpMethod ?? 'GET', path: parsed.wsPath ?? extra.wsPath ?? '/', headers: wsHeaders, ...(network === 'h2' ? tlsFields : {}),
      }),
    }
  }
  if (network === 'grpc') {
    return { grpc: compactObject({ service_name: extra.grpcServiceName ?? extra.serviceName ?? parsed.wsPath, user_agent: extra.grpcUserAgent, ...tlsFields }) }
  }
  return undefined
}
