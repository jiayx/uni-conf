import { create } from 'zustand'
import type { ProxyRule } from '@uni-conf/types'
import { api } from '@/lib/api'
import { applyBatchEnabled, nextFetchSequence, removeById, replaceById, runFetch, sortByOrder } from './crud'

interface RulesState {
  rules: ProxyRule[]
  loading: boolean
  error: string | null
  fetchRules: () => Promise<void>
  addRule: (data: Omit<ProxyRule, 'id' | 'createdAt' | 'updatedAt'>) => Promise<void>
  updateRule: (id: string, data: Partial<ProxyRule>) => Promise<void>
  setRulesEnabled: (ids: string[], enabled: boolean) => Promise<void>
  deleteRule: (id: string) => Promise<void>
  reorderRules: (orderedIds: string[]) => Promise<void>
  batchAddRules: (data: Omit<ProxyRule, 'id' | 'createdAt' | 'updatedAt'>[]) => Promise<void>
  reset: () => void
}

export const useRulesStore = create<RulesState>((set) => ({
  rules: [],
  loading: false,
  error: null,
  fetchRules: () => runFetch(set, 'rules', async () => sortByOrder(await api.rules.list()), e => (e as Error).message),
  addRule: async (data) => {
    const rule = await api.rules.create(data)
    set(s => ({ rules: sortByOrder([...s.rules, rule]) }))
  },
  updateRule: async (id, data) => {
    const updated = await api.rules.update(id, data)
    set(s => ({ rules: sortByOrder(replaceById(s.rules, id, updated)) }))
  },
  setRulesEnabled: async (ids, enabled) => {
    const result = await api.rules.setEnabled(ids, enabled)
    set(s => ({ rules: applyBatchEnabled(s.rules, result) }))
  },
  deleteRule: async (id) => {
    await api.rules.remove(id)
    set(s => ({ rules: removeById(s.rules, id) }))
  },
  reorderRules: async (orderedIds) => {
    set({ rules: sortByOrder(await api.rules.reorder(orderedIds)) })
  },
  batchAddRules: async (data) => {
    const rules = await api.rules.batchCreate(data)
    set(s => ({ rules: sortByOrder([...s.rules, ...rules]) }))
  },
  reset: () => {
    nextFetchSequence(set, 'rules')
    set({ rules: [], loading: false, error: null })
  },
}))
