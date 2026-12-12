export type ConvertibleRuleSetTarget = 'mihomo' | 'singbox' | 'surge' | 'loon' | 'shadowrocket' | 'quantumultx' | 'egern'
export type RuleSetRuleTarget = ConvertibleRuleSetTarget | 'stash'

export interface RuleSetRuleResolution {
  level: 'full' | 'convert' | 'unsupported'
  type: string
  payload: string
  reason?: 'protocol-to-network' | 'network-to-protocol' | 'unsupported-rule-value'
}

const TCP_UDP = new Set(['tcp', 'udp'])
const PROTOCOL_VALUES: Partial<Record<RuleSetRuleTarget, { values: Set<string>; upper?: boolean }>> = {
  singbox: { values: new Set(['http', 'tls', 'quic', 'stun', 'dns', 'bittorrent', 'dtls', 'ssh', 'rdp', 'ntp']) },
  surge: { values: new Set(['http', 'https', 'tcp', 'udp', 'doh', 'doh3', 'doq', 'quic', 'stun']), upper: true },
  loon: { values: TCP_UDP, upper: true },
  egern: { values: new Set(['tcp', 'udp', 'http', 'https', 'quic', 'stun']) },
}

export function resolveRuleSetRuleForTarget(type: string, payload: string, target: RuleSetRuleTarget): RuleSetRuleResolution {
  const value = payload.trim().toLowerCase()
  if (type === 'NETWORK') {
    if (target === 'singbox' && (TCP_UDP.has(value) || value === 'icmp')) return { level: 'full', type, payload: value }
    if (TCP_UDP.has(value)) {
      if (target === 'mihomo' || target === 'stash') return { level: 'full', type, payload: value }
      if (target === 'surge' || target === 'loon') {
        return { level: 'convert', type: 'PROTOCOL', payload: value.toUpperCase(), reason: 'network-to-protocol' }
      }
      if (target === 'egern') return { level: 'convert', type: 'PROTOCOL', payload: value, reason: 'network-to-protocol' }
    }
  } else if (type === 'PROTOCOL') {
    if ((target === 'mihomo' || target === 'stash' || target === 'singbox') && TCP_UDP.has(value)) {
      return { level: 'convert', type: 'NETWORK', payload: value, reason: 'protocol-to-network' }
    }
    const spec = PROTOCOL_VALUES[target]
    if (spec?.values.has(value)) {
      return { level: 'full', type, payload: spec.upper ? value.toUpperCase() : value }
    }
  }
  return { level: 'unsupported', type, payload, reason: 'unsupported-rule-value' }
}
