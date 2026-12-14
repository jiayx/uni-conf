import { create } from 'zustand'
import type { NodeCollection, NodeCollectionSummary, ProxyNode } from '@uni-conf/types'
import { api } from '@/lib/api'
import { nextFetchSequence, removeById, runFetch } from './crud'

interface CollectionsState {
  collections: NodeCollectionSummary[]
  previews: Record<string, ProxyNode[]>
  loading: boolean
  error: unknown | null
  fetchCollections: () => Promise<void>
  addCollection: (data: Omit<NodeCollection, 'id' | 'createdAt' | 'updatedAt'>) => Promise<void>
  updateCollection: (id: string, data: Partial<NodeCollection>) => Promise<void>
  deleteCollection: (id: string) => Promise<void>
  previewCollection: (id: string) => Promise<ProxyNode[]>
  clearPreviews: () => void
  reset: () => void
}

export const useCollectionsStore = create<CollectionsState>((set, get) => ({
  collections: [],
  previews: {},
  loading: false,
  error: null,
  fetchCollections: async () => {
    await runFetch(set, 'collections', async () => {
      const items = await api.collections.list()
      set({ previews: {} })
      return items
    })
  },
  addCollection: async (data) => {
    const collection = await api.collections.create(data)
    set(s => ({ collections: [...s.collections, { ...collection, nodeCount: 0 }], previews: {} }))
    try {
      await get().fetchCollections()
    } catch {
      // Keep the newly created item visible if summary refresh fails.
    }
  },
  updateCollection: async (id, data) => {
    const updated = await api.collections.update(id, data)
    set(s => {
      const { [id]: _, ...restPreviews } = s.previews
      return {
        collections: s.collections.map(c => (c.id === id ? { ...updated, nodeCount: c.nodeCount } : c)),
        previews: restPreviews,
      }
    })
    try {
      await get().fetchCollections()
    } catch {
      // Keep updated collection visible if summary refresh fails.
    }
  },
  deleteCollection: async (id) => {
    await api.collections.remove(id)
    set(s => {
      const { [id]: _, ...restPreviews } = s.previews
      return { collections: removeById(s.collections, id), previews: restPreviews }
    })
  },
  previewCollection: async (id) => {
    const nodes = await api.collections.preview(id)
    set(s => ({ previews: { ...s.previews, [id]: nodes } }))
    return nodes
  },
  clearPreviews: () => set({ previews: {} }),
  reset: () => {
    nextFetchSequence(set, 'collections')
    set({ collections: [], previews: {}, loading: false, error: null })
  },
}))
