import { useMemo } from 'react'
import { DEFAULT_RULE_TARGET_GROUP_ID, isRuleTargetGroup, isWorkspaceEntityId } from '@uni-conf/shared'
import type { ProxyGroup } from '@uni-conf/types'

export function useRuleTargetGroups(groups: readonly ProxyGroup[]) {
  return useMemo(() => {
    const ruleTargetGroups = groups.filter(isRuleTargetGroup)
    const enabledGroups = ruleTargetGroups.filter(group => group.enabled)
    const targetGroups = enabledGroups.length > 0 ? enabledGroups : ruleTargetGroups
    const defaultTargetGroupId =
      targetGroups.find(group => isWorkspaceEntityId(group.id, DEFAULT_RULE_TARGET_GROUP_ID))?.id
      ?? targetGroups[0]?.id
      ?? ''
    const groupNameMap = new Map(groups.map(group => [group.id, group.name]))
    const getGroupName = (id: string) => groupNameMap.get(id) ?? id
    return { ruleTargetGroups, targetGroups, defaultTargetGroupId, getGroupName }
  }, [groups])
}
