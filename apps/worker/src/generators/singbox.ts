import type { ExportDnsPolicy, NormalizedProxyConfig, ProxyGroup, ProxyNode, ProxyRule, RemoteRuleSet } from '@uni-conf/types'
import {
  DEFAULT_HEALTH_CHECK,
  DEFAULT_RULE_TARGET_GROUP_ID,
  isRuleSetFormatCompatible,
  isWorkspaceEntityId,
  parseRulePortPayload,
  parseSingboxWireGuardEndpoint,
  readNodeNetworkOptions,
  resolveRuleForExport,
  SINGBOX_NETWORK_PROTOCOLS,
} from '@uni-conf/shared'
import { resolveRemoteRuleSetForExport } from './remote-rule-set-resolver'
import {
  customRealIpDomains,
  DEFAULT_FAKE_IP_POLICY,
  MANAGED_FAKE_IP_FILTER_TAG,
  QUIXOTIC_FAKE_IP_FILTER_SRS_URL,
} from './dns-policy'
import {
  anytlsFingerprint,
  type ClientGeneratorOptions,
  configStringArray,
  filterCollectionNodeNames,
  healthCheckUrl,
  isNativeOutletGroup,
  nativeObject,
  RULE_DOWNLOAD_CDN,
  ruleDownloadUrl,
  safeTag,
  sortRemoteRuleSets,
  vlessRealityOptions,
} from './common'

export function generateSingboxJson(
  nodes: ProxyNode[],
  groups: ProxyGroup[],
  rules: ProxyRule[],
  remoteSets: RemoteRuleSet[],
  collectionNodeNames: Record<string, string[]> = {},
  options: ClientGeneratorOptions = {},
): string {
  const dnsPolicy = options.dnsPolicy ?? DEFAULT_FAKE_IP_POLICY
  const proxyDetour = defaultPolicyName(groups)
  const serializedNodes = nodes.flatMap<{ node: ProxyNode; outbound?: object; endpoint?: object }>((node) => {
    if (node.protocol === 'wireguard') return [{ node, endpoint: nodeToWireGuardEndpoint(node) }]
    const outbound = nodeToSingbox(node)
    return outbound ? [{ node, outbound }] : []
  })
  const endpoints = serializedNodes.flatMap(item => (item.endpoint ? [item.endpoint] : []))
  const serializableNodes = serializedNodes.map(item => item.node)
  const filteredCollections = filterCollectionNodeNames(collectionNodeNames, new Set(serializableNodes.map(n => n.name)))

  return JSON.stringify({
    $schema: 'https://sing-box.sagernet.org/schema.json',
    http_clients: [{ tag: 'ruleSetHttp', ...(proxyDetour !== 'direct' ? { detour: proxyDetour } : {}) }],
    log: { level: 'warn', timestamp: true },
    dns: buildDns(dnsPolicy, proxyDetour),
    inbounds: [
      { type: 'tun', tag: 'tun-in', address: ['172.19.0.1/30'], mtu: 9000, stack: 'system', auto_route: true, strict_route: true },
      { type: 'mixed', tag: 'mixed-in', listen: '127.0.0.1', listen_port: 2080, set_system_proxy: false },
    ],
    ...(endpoints.length > 0 ? { endpoints } : {}),
    outbounds: [
      ...serializedNodes.flatMap(item => (item.outbound ? [item.outbound] : [])),
      ...groups.filter(g => !isNativeOutletGroup(g)).flatMap((g) => {
        const ob = groupToSingbox(g, serializableNodes, groups, filteredCollections)
        return ob ? [ob] : []
      }),
      { type: 'direct', tag: 'direct' },
    ],
    route: buildRoute(rules, groups, remoteSets, options.ruleSetConversionBaseUrl),
    experimental: {
      cache_file: { enabled: true, path: 'cache.db', cache_id: 'uni-conf', store_fakeip: true },
    },
  }, null, 2)
}

function buildDns(policy: ExportDnsPolicy, proxyDetour: string): object {
  const hasProxyDetour = proxyDetour !== 'direct'
  return {
    servers: [
      { type: 'tls', tag: 'proxyDns', server: '8.8.8.8', ...(hasProxyDetour ? { detour: proxyDetour } : {}) },
      { type: 'https', tag: 'localDns', server: '223.5.5.5', path: '/dns-query' },
      { type: 'fakeip', tag: 'fakeip', inet4_range: '198.18.0.0/15' },
    ],
    rules: [
      { rule_set: MANAGED_FAKE_IP_FILTER_TAG, action: 'route', server: 'localDns' },
      ...customRealIpDomains(policy).map(domain => ({
        ...(domain.startsWith('*.') ? { domain_suffix: domain.slice(2) } : { domain }),
        action: 'route',
        server: 'localDns',
      })),
      { query_type: ['A'], action: 'route', server: 'fakeip' },
      { rule_set: 'geosite-cn', action: 'route', server: 'localDns' },
    ],
    final: hasProxyDetour ? 'proxyDns' : 'localDns',
    strategy: 'ipv4_only',
    disable_cache: false,
    disable_expire: false,
    cache_capacity: 4096,
  }
}

// ─── Node serialization ───────────────────────────────────────────────────────

function singboxTls(cfg: NormalizedProxyConfig, server: string): Record<string, unknown> {
  return { enabled: true, server_name: cfg.sni ?? server, insecure: cfg.skipCertVerify ?? false }
}

function nodeToSingbox(node: ProxyNode): object | null {
  const outbound = serializeSingboxOutbound(node)
  if (!outbound || !SINGBOX_NETWORK_PROTOCOLS.has(node.protocol)) return outbound
  const { udp } = readNodeNetworkOptions(node.parsedConfig.extra)
  if (udp === false) outbound.network = 'tcp'
  if (udp === true && (outbound.network === 'tcp' || (Array.isArray(outbound.network) && !outbound.network.includes('udp')))) {
    delete outbound.network
  }
  return outbound
}

function serializeSingboxOutbound(node: ProxyNode): Record<string, unknown> | null {
  if (node.protocol === 'ssr' || node.protocol === 'wireguard') return null
  const native = nativeObject(node.rawConfig, 'singbox')
  if (native && typeof native.type === 'string' && native.server_port !== undefined && native.server !== undefined) {
    return { ...native, tag: node.name, server: node.server, server_port: node.port }
  }

  const cfg = node.parsedConfig
  const extra = cfg.extra ?? {}
  const base = { tag: node.name, server: node.server, server_port: node.port }

  switch (node.protocol) {
    case 'ss':
      return { type: 'shadowsocks', ...base, method: String(extra.cipher ?? extra.method ?? 'aes-256-gcm'), password: cfg.password ?? '' }
    case 'vmess': {
      const ob: Record<string, unknown> = {
        type: 'vmess', ...base, uuid: cfg.uuid ?? '', alter_id: Number(extra.alterId ?? 0),
        security: String(extra.cipher ?? extra.security ?? 'auto'),
        ...(cfg.tls ? { tls: singboxTls(cfg, node.server) } : {}),
      }
      if (cfg.network === 'ws') ob.transport = { type: 'ws', path: cfg.wsPath ?? '/', headers: cfg.wsHeaders ? { ...cfg.wsHeaders } : {} }
      else if (cfg.network === 'grpc') ob.transport = { type: 'grpc', service_name: String(extra.grpcServiceName ?? '') }
      return ob
    }
    case 'vless': {
      const ob: Record<string, unknown> = { type: 'vless', ...base, uuid: cfg.uuid ?? '', flow: String(extra.flow ?? '') }
      if (cfg.tls) ob.tls = singboxTls(cfg, node.server)
      const reality = vlessRealityOptions(extra)
      if (reality) ob.tls = { ...(ob.tls as Record<string, unknown> | undefined), reality: { enabled: true, public_key: reality.publicKey, short_id: reality.shortId } }
      return ob
    }
    case 'trojan':
      return { type: 'trojan', ...base, password: cfg.password ?? '', tls: singboxTls(cfg, node.server) }
    case 'hysteria2':
      return {
        type: 'hysteria2', ...base, password: cfg.password ?? '', tls: singboxTls(cfg, node.server),
        ...(extra.obfs ? { obfs: { type: String(extra.obfs), password: String(extra.obfsPassword ?? '') } } : {}),
      }
    case 'hysteria':
      return {
        type: 'hysteria', ...base, up_mbps: Number(extra.upMbps ?? 100), down_mbps: Number(extra.downMbps ?? 100),
        auth_str: cfg.password ?? String(extra.authStr ?? extra.auth ?? ''), tls: singboxTls(cfg, node.server),
      }
    case 'tuic':
      return {
        type: 'tuic', ...base, uuid: cfg.uuid ?? '', password: cfg.password ?? '',
        congestion_control: String(extra.congestionControl ?? 'bbr'), tls: singboxTls(cfg, node.server),
      }
    case 'anytls': {
      const tls = singboxTls(cfg, node.server)
      const fp = anytlsFingerprint(extra)
      if (fp) tls.utls = { enabled: true, fingerprint: fp }
      const alpn = configStringArray(extra.alpn)
      if (alpn.length > 0) tls.alpn = alpn
      return { type: 'anytls', ...base, password: cfg.password ?? '', tls }
    }
    case 'shadowtls':
      return { type: 'shadowtls', ...base, password: cfg.password ?? '', tls: singboxTls(cfg, node.server) }
    case 'ssh':
      return { type: 'ssh', ...base, user: String(extra.username ?? 'root'), ...(cfg.password ? { password: cfg.password } : {}) }
    case 'socks5':
      return {
        type: 'socks', ...base, version: '5',
        ...(extra.username ? { username: String(extra.username) } : {}),
        ...(cfg.password ? { password: cfg.password } : {}),
      }
    case 'http':
    case 'https':
      return {
        type: 'http', ...base,
        ...(extra.username ? { username: String(extra.username) } : {}),
        ...(cfg.password ? { password: cfg.password } : {}),
        ...(node.protocol === 'https' || cfg.tls ? { tls: singboxTls(cfg, node.server) } : {}),
      }
    default:
      return null
  }
}

function nodeToWireGuardEndpoint(node: ProxyNode): object {
  const extra = node.parsedConfig.extra ?? {}
  const localAddr = (value: unknown) => { const addrs = configStringArray(value); return addrs.length > 0 ? addrs : ['10.0.0.2/32'] }
  const allowedIps = configStringArray(extra.allowedIPs ?? extra.allowedIps ?? extra.allowed_ips)
  const nativeEndpoint = parseSingboxWireGuardEndpoint(nativeObject(node.rawConfig, 'singboxEndpoint'))
  if (nativeEndpoint) {
    const rawPeers = nativeEndpoint.rawConfig.peers as Record<string, unknown>[]
    const primaryPeer: Record<string, unknown> = {
      ...rawPeers[0],
      address: node.server,
      port: node.port,
      ...(extra.publicKey !== undefined ? { public_key: String(extra.publicKey) } : {}),
      ...(extra.presharedKey !== undefined ? { pre_shared_key: String(extra.presharedKey) } : {}),
      ...(extra.reserved !== undefined ? { reserved: extra.reserved } : {}),
      ...(allowedIps.length > 0 ? { allowed_ips: allowedIps } : {}),
    }
    return {
      ...nativeEndpoint.rawConfig,
      tag: node.name,
      address: localAddr(extra.ip ?? extra.address ?? nativeEndpoint.rawConfig.address),
      private_key: String(extra.privateKey ?? nativeEndpoint.rawConfig.private_key ?? ''),
      peers: [primaryPeer, ...rawPeers.slice(1).map(peer => ({ ...peer }))],
    }
  }
  return {
    type: 'wireguard',
    tag: node.name,
    address: localAddr(extra.ip ?? extra.address),
    private_key: String(extra.privateKey ?? ''),
    peers: [{
      address: node.server,
      port: node.port,
      public_key: String(extra.publicKey ?? ''),
      allowed_ips: allowedIps.length > 0 ? allowedIps : ['0.0.0.0/0', '::/0'],
      ...(extra.presharedKey ? { pre_shared_key: String(extra.presharedKey) } : {}),
      ...(extra.reserved ? { reserved: extra.reserved } : {}),
    }],
  }
}

// ─── Group & Route serialization ──────────────────────────────────────────────

function groupToSingbox(
  group: ProxyGroup,
  allNodes: ProxyNode[],
  allGroups: ProxyGroup[],
  collectionNodeNames: Record<string, string[]>,
): object | null {
  const collectionNames = group.collectionIds.flatMap(id => collectionNodeNames[id] ?? [])
  const outbounds = [
    ...group.builtins.flatMap(b => (b === 'REJECT' ? [] : ['direct'])),
    ...group.groupIds.flatMap((gid) => {
      const nested = allGroups.find(item => item.id === gid)
      if (!nested || nested.type === 'reject') return []
      return [nested.type === 'direct' ? 'direct' : nested.name]
    }),
    ...(collectionNames.length > 0
      ? collectionNames
      : group.collectionIds.length === 0 && group.groupIds.length === 0 && group.builtins.length === 0
        ? allNodes.map(n => n.name)
        : []),
  ]
  const deduped = [...new Set(outbounds)]
  if (deduped.length === 0) deduped.push('direct')

  if (group.type === 'url-test') {
    return {
      type: 'urltest',
      tag: group.name,
      outbounds: deduped,
      url: healthCheckUrl(group.testUrl),
      interval: `${group.interval ?? DEFAULT_HEALTH_CHECK.interval}s`,
      tolerance: group.tolerance ?? DEFAULT_HEALTH_CHECK.tolerance,
    }
  }
  if (group.type === 'select' || group.type === 'fallback' || group.type === 'load-balance') {
    return { type: 'selector', tag: group.name, outbounds: deduped, default: deduped[0] }
  }
  return null
}

function buildRoute(
  rules: ProxyRule[],
  groups: ProxyGroup[],
  remoteSets: RemoteRuleSet[],
  ruleSetConversionBaseUrl?: string,
): object {
  const routeRules: object[] = [
    { action: 'sniff' },
    { protocol: 'dns', action: 'hijack-dns' },
    { ip_is_private: true, outbound: 'direct' },
  ]
  const enabledRules = rules.filter(r => r.enabled).sort((a, b) => a.order - b.order)
  const matchRule = enabledRules.find(r => r.type === 'MATCH')

  for (const rule of enabledRules) {
    if (rule.type === 'MATCH') continue
    const sbRule = ruleToSingbox(rule, singboxRouteTarget(rule.targetGroupId, groups))
    if (sbRule) routeRules.push(sbRule)
  }

  const ruleSetTags = new Set(['geosite-cn', 'geosite-geolocation-!cn', MANAGED_FAKE_IP_FILTER_TAG])
  const ruleSets: object[] = [
    buildGeoRuleSet('geosite', 'geosite-cn'),
    buildGeoRuleSet('geosite', 'geosite-geolocation-!cn'),
    {
      tag: MANAGED_FAKE_IP_FILTER_TAG,
      type: 'remote',
      format: 'binary',
      url: ruleDownloadUrl(QUIXOTIC_FAKE_IP_FILTER_SRS_URL),
      http_client: 'ruleSetHttp',
      update_interval: '24h',
    },
  ]
  for (const [kind, ruleType] of [['geosite', 'GEOSITE'], ['geoip', 'GEOIP']] as const) {
    for (const rule of enabledRules) {
      if (rule.type !== ruleType) continue
      const suffix = rule.payload.trim().toLowerCase()
      const tag = `${kind}-${suffix}`
      if (suffix && !ruleSetTags.has(tag)) {
        ruleSets.push(buildGeoRuleSet(kind, tag))
        ruleSetTags.add(tag)
      }
    }
  }

  for (const rs of sortRemoteRuleSets(remoteSets)) {
    if (!rs.enabled) continue
    const resolved = resolveRemoteRuleSetForExport(rs, 'singbox', ruleSetConversionBaseUrl)
    if (!resolved || !isRuleSetFormatCompatible('singbox', resolved.format)) continue
    const tag = safeTag(rs.name)
    if (!ruleSetTags.has(tag)) {
      ruleSets.push({
        tag,
        type: 'remote',
        format: resolved.format === 'singbox' && !resolved.converted ? 'binary' : 'source',
        url: resolved.url,
        http_client: 'ruleSetHttp',
        update_interval: `${rs.updateInterval}h`,
      })
      ruleSetTags.add(tag)
    }
    if (rs.presetSource === 'quixotic' && rs.presetId === 'cncidr-resolve') {
      routeRules.push({ action: 'resolve', server: 'localDns', strategy: 'ipv4_only' })
    }
    routeRules.push({ rule_set: [tag], ...singboxRouteTarget(rs.targetGroupId, groups) })
  }

  const finalTarget = matchRule ? singboxRouteTarget(matchRule.targetGroupId, groups) : { outbound: defaultPolicyName(groups) }
  if ('action' in finalTarget) routeRules.push(finalTarget)

  return {
    rules: routeRules,
    rule_set: ruleSets,
    ...('outbound' in finalTarget ? { final: finalTarget.outbound } : {}),
    auto_detect_interface: true,
    default_domain_resolver: 'localDns',
    default_http_client: 'ruleSetHttp',
  }
}

const buildGeoRuleSet = (kind: 'geosite' | 'geoip', tag: string) => ({
  tag,
  type: 'remote',
  format: 'binary',
  url: `${RULE_DOWNLOAD_CDN}/gh/SagerNet/sing-${kind}@rule-set/${tag}.srs`,
  http_client: 'ruleSetHttp',
  update_interval: '1d',
})

const resolveSingboxGroupName = (group: ProxyGroup) => (group.type === 'direct' ? 'direct' : group.name)

function defaultPolicyName(groups: ProxyGroup[]): string {
  const group = groups.find(item => isWorkspaceEntityId(item.id, DEFAULT_RULE_TARGET_GROUP_ID))
  return group ? resolveSingboxGroupName(group) : 'direct'
}

function singboxRouteTarget(groupId: string, groups: ProxyGroup[]): { outbound: string } | { action: 'reject' } {
  const group = groups.find(item => item.id === groupId)
  return group?.type === 'reject' ? { action: 'reject' } : { outbound: group ? resolveSingboxGroupName(group) : groupId }
}

const SINGBOX_RULE_FIELD: Record<string, string> = {
  DOMAIN: 'domain', 'DOMAIN-SUFFIX': 'domain_suffix', 'DOMAIN-KEYWORD': 'domain_keyword',
  'DOMAIN-REGEX': 'domain_regex', 'IP-CIDR': 'ip_cidr', 'IP-CIDR6': 'ip_cidr',
  'SRC-IP-CIDR': 'source_ip_cidr', 'PROCESS-NAME': 'process_name', 'PROCESS-PATH': 'process_path',
  PROTOCOL: 'protocol', NETWORK: 'network',
}

function ruleToSingbox(rule: ProxyRule, target: { outbound: string } | { action: 'reject' }): object | null {
  const resolution = resolveRuleForExport(rule.type, rule.payload, 'singbox')
  if (resolution.level === 'unsupported') return null
  const payload = resolution.payload
  const simpleField = SINGBOX_RULE_FIELD[resolution.type]
  if (simpleField) return { [simpleField]: [payload], ...target }
  if (resolution.type === 'GEOIP') return { rule_set: [`geoip-${payload.trim().toLowerCase()}`], ...target }
  if (resolution.type === 'GEOSITE') return { rule_set: [`geosite-${payload.trim().toLowerCase()}`], ...target }
  if (resolution.type === 'RULE-SET') return { rule_set: [safeTag(payload)], ...target }
  if (resolution.type === 'PORT' || resolution.type === 'SRC-PORT') {
    const parsed = parseRulePortPayload(payload)
    if (!parsed) return null
    const field = resolution.type === 'PORT' ? 'port' : 'source_port'
    return parsed.kind === 'single' ? { [field]: [parsed.port], ...target } : { [`${field}_range`]: [parsed.range], ...target }
  }
  return resolution.type === 'MATCH' ? target : null
}
