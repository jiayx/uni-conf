import { useCollectionsStore } from './collections.store'
import { useGroupsStore } from './groups.store'
import { useNodesStore } from './nodes.store'
import { useRulesStore } from './rules.store'
import { useSettingsStore } from './settings.store'
import { useSourcesStore } from './sources.store'

export { useSourcesStore } from './sources.store'
export { useNodesStore } from './nodes.store'
export { useCollectionsStore } from './collections.store'
export { useGroupsStore } from './groups.store'
export { useRulesStore } from './rules.store'
export { useSettingsStore } from './settings.store'

export function resetAllStores(): void {
  useSourcesStore.getState().reset()
  useNodesStore.getState().reset()
  useCollectionsStore.getState().reset()
  useGroupsStore.getState().reset()
  useRulesStore.getState().reset()
  useSettingsStore.getState().reset()
}
