import { create } from 'zustand'
import type { ProxyGroup } from '@uni-conf/types'
import { api } from '@/lib/api'
import { nextFetchSequence, removeById, replaceById, runFetch, sortByOrder } from './crud'

interface GroupsState {
  groups: ProxyGroup[]
  loading: boolean
  error: unknown | null
  fetchGroups: () => Promise<void>
  addGroup: (data: Omit<ProxyGroup, 'id' | 'createdAt' | 'updatedAt'>) => Promise<void>
  updateGroup: (id: string, data: Partial<ProxyGroup>) => Promise<void>
  deleteGroup: (id: string) => Promise<void>
  reorderGroups: (orderedIds: string[]) => Promise<void>
  reset: () => void
}

export const useGroupsStore = create<GroupsState>((set) => ({
  groups: [],
  loading: false,
  error: null,
  fetchGroups: () => runFetch(set, 'groups', async () => sortByOrder(await api.groups.list())),
  addGroup: async (data) => {
    const group = await api.groups.create(data)
    set(s => ({ groups: sortByOrder([...s.groups, group]) }))
  },
  updateGroup: async (id, data) => {
    const updated = await api.groups.update(id, data)
    set(s => ({ groups: sortByOrder(replaceById(s.groups, id, updated)) }))
  },
  deleteGroup: async (id) => {
    await api.groups.remove(id)
    set(s => ({ groups: removeById(s.groups, id) }))
  },
  reorderGroups: async (orderedIds) => {
    set({ groups: sortByOrder(await api.groups.reorder(orderedIds)) })
  },
  reset: () => {
    nextFetchSequence(set, 'groups')
    set({ groups: [], loading: false, error: null })
  },
}))
