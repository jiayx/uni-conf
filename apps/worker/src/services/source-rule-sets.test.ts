import { describe, expect, it } from 'vitest'
import { discoverSourceRemoteRuleSets } from './source-rule-sets'

describe('subscription source rule sets', () => {
  it('discovers referenced and unreferenced HTTP providers and resolves relative URLs', () => {
    expect(discoverSourceRemoteRuleSets(`
rule-providers:
  streaming:
    type: http
    behavior: classical
    url: ./rules/streaming.yaml
    interval: 7200
  local-only:
    type: file
    path: ./rules/local.yaml
  binary:
    type: http
    format: mrs
    url: https://rules.example.com/binary.mrs
  unreferenced:
    type: http
    format: text
    behavior: domain
    url: https://rules.example.com/unreferenced.list
rules:
  - RULE-SET,streaming,Streaming
`, 'mihomo', 'https://subscription.example.com/config/main.yaml')).toEqual([
      {
        key: 'streaming',
        name: 'streaming',
        url: 'https://subscription.example.com/config/rules/streaming.yaml',
        format: 'mihomo',
        behavior: 'classical',
        updateInterval: 2,
        upstreamTarget: 'Streaming',
        referenced: true,
      },
      {
        key: 'unreferenced',
        name: 'unreferenced',
        url: 'https://rules.example.com/unreferenced.list',
        format: 'text',
        behavior: 'domain',
        updateInterval: 24,
        upstreamTarget: undefined,
        referenced: false,
      },
    ])
  })

  it('discovers MRS providers with an explicit supported behavior', () => {
    expect(discoverSourceRemoteRuleSets(`
rule-providers:
  private:
    type: http
    format: mrs
    behavior: ipcidr
    url: https://rules.example.com/private.mrs
`, 'mihomo')).toEqual([
      expect.objectContaining({
        key: 'private',
        format: 'mrs',
        behavior: 'ipcidr',
        url: 'https://rules.example.com/private.mrs',
      }),
    ])
  })
})
