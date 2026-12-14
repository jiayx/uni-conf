import { create } from 'zustand'
import type {
  ProxySource,
  SourceCreateInput,
  SourceCreateResult,
  SourceImportInput,
  SourceRefreshResult,
} from '@uni-conf/types'
import { api } from '@/lib/api'
import { nextFetchSequence, removeById, replaceById, runFetch } from './crud'

interface SourcesState {
  sources: ProxySource[]
  loading: boolean
  error: unknown | null
  refreshResults: Record<string, SourceRefreshResult>
  refreshErrors: Record<string, string>
  fetchSources: () => Promise<void>
  addSource: (data: SourceCreateInput) => Promise<SourceCreateResult>
  importSource: (data: SourceImportInput) => Promise<SourceCreateResult>
  updateSource: (id: string, data: Partial<ProxySource>) => Promise<void>
  deleteSource: (id: string) => Promise<void>
  refreshSource: (id: string) => Promise<SourceRefreshResult>
  reset: () => void
}

function applyCreateResult(
  s: Pick<SourcesState, 'sources' | 'refreshResults' | 'refreshErrors'>,
  result: SourceCreateResult,
): Pick<SourcesState, 'sources' | 'refreshResults' | 'refreshErrors'> {
  const refreshErrors = { ...s.refreshErrors }
  const refreshResults = { ...s.refreshResults }
  if (result.refresh) {
    refreshResults[result.source.id] = result.refresh
    delete refreshErrors[result.source.id]
  }
  if (result.refreshError) {
    refreshErrors[result.source.id] = result.refreshError
    delete refreshResults[result.source.id]
  }
  return { sources: [...s.sources, result.source], refreshResults, refreshErrors }
}

export const useSourcesStore = create<SourcesState>((set, get) => ({
  sources: [],
  loading: false,
  error: null,
  refreshResults: {},
  refreshErrors: {},
  fetchSources: () => runFetch(set, 'sources', () => api.sources.list()),
  addSource: async (data) => {
    const result = await api.sources.create(data)
    set(s => applyCreateResult(s, result))
    return result
  },
  importSource: async (data) => {
    const result = await api.sources.import(data)
    set(s => applyCreateResult(s, result))
    return result
  },
  updateSource: async (id, data) => {
    const updated = await api.sources.update(id, data)
    set(s => ({ sources: replaceById(s.sources, id, updated) }))
  },
  deleteSource: async (id) => {
    await api.sources.remove(id)
    set(s => ({ sources: removeById(s.sources, id) }))
  },
  refreshSource: async (id) => {
    try {
      const result = await api.sources.refresh(id)
      set(s => {
        const { [id]: _, ...refreshErrors } = s.refreshErrors
        return { refreshResults: { ...s.refreshResults, [id]: result }, refreshErrors }
      })
      if (result.success) await get().fetchSources()
      return result
    } catch (e) {
      const message = (e as Error).message
      set(s => {
        const { [id]: _, ...refreshResults } = s.refreshResults
        return { refreshResults, refreshErrors: { ...s.refreshErrors, [id]: message } }
      })
      throw e
    }
  },
  reset: () => {
    nextFetchSequence(set, 'sources')
    set({ sources: [], loading: false, error: null, refreshResults: {}, refreshErrors: {} })
  },
}))
