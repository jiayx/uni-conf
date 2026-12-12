import { EXPORT_SUBSCRIPTION_FORMATS } from '@uni-conf/shared'
import type { ExportFormat } from '@uni-conf/types'

export const EXPORT_FORMAT_NAMES: Record<ExportFormat, string> = {
  mihomo: 'Mihomo / Clash.Meta',
  singbox: 'sing-box',
  loon: 'Loon',
  surge: 'Surge',
  shadowrocket: 'Shadowrocket',
  quantumultx: 'Quantumult X',
  stash: 'Stash',
  egern: 'Egern',
  nodes_base64: 'Node Subscription (Base64)',
  nodes_raw: 'Node Subscription (Raw)',
}

const EXPORT_FORMAT_SUFFIXES: Partial<Record<ExportFormat, string>> = {
  mihomo: 'YAML',
  singbox: 'JSON',
  loon: 'CONF',
  surge: 'CONF',
  shadowrocket: 'CONF',
  quantumultx: 'CONF',
  stash: 'YAML',
  egern: 'YAML',
}

export const EXPORT_FORMAT_OPTIONS = EXPORT_SUBSCRIPTION_FORMATS.map(value => ({
  value,
  label: EXPORT_FORMAT_SUFFIXES[value]
    ? `${EXPORT_FORMAT_NAMES[value]} ${EXPORT_FORMAT_SUFFIXES[value]}`
    : EXPORT_FORMAT_NAMES[value],
}))
