import { describe, expect, it } from 'vitest'
import {
  resolveExportConfigName,
  resolveExportConfigUpdateName,
  validateExportConfigWrite,
} from './export'

describe('export route helpers', () => {
  it('derives export config names from the target format', () => {
    expect(resolveExportConfigName(undefined, 'mihomo')).toBe('Mihomo / Clash.Meta 配置')
    expect(resolveExportConfigName('', 'singbox')).toBe('sing-box 配置')
  })

  it('trims user-provided export config names', () => {
    expect(resolveExportConfigName('  Router Config  ', 'mihomo')).toBe('Router Config')
  })

  it('normalizes update names only when the client submits a name field', () => {
    expect(resolveExportConfigUpdateName(undefined, 'singbox', 'mihomo')).toBeUndefined()
    expect(resolveExportConfigUpdateName('', 'singbox', 'mihomo')).toBe('sing-box 配置')
    expect(resolveExportConfigUpdateName('   ', undefined, 'stash')).toBe('Stash 配置')
    expect(resolveExportConfigUpdateName('  Travel  ', 'mihomo', 'singbox')).toBe('Travel')
  })

  it('validates export config enabled boolean flag', () => {
    expect(validateExportConfigWrite({ enabled: false })).toEqual({ valid: true })
    expect(validateExportConfigWrite({ enabled: 'yes' as never })).toEqual({
      valid: false,
      error: 'enabled must be a boolean',
    })
  })
})
