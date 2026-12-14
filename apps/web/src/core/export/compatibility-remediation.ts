import type { CompatibilityWarning, CompatibilityWarningRemediation } from '@uni-conf/types'

export interface CompatibilityRemediationAction {
  to: string
  labelKey: string
}

export function compatibilityRemediationAction(
  warning: CompatibilityWarning,
): CompatibilityRemediationAction | null {
  return remediationAction(warning.remediation)
}

export function remediationAction(
  remediation: CompatibilityWarningRemediation | undefined,
): CompatibilityRemediationAction | null {
  if (!remediation) return null

  if (remediation.target === 'settings') {
    return {
      to: `/settings#${remediation.section}`,
      labelKey: 'preview.fix_settings',
    }
  }

  const edit = remediation.id ? `edit=${encodeURIComponent(remediation.id)}` : ''
  return {
    to: `/${remediation.target}${edit ? `?${edit}` : ''}`,
    labelKey: `preview.fix_${remediation.target.replaceAll('-', '_')}`,
  }
}
