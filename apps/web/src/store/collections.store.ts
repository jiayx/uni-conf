import { create } from 'zustand'
import type { NodeCollection, NodeCollectionSummary, ProxyNode } from '@uni-conf/types'
import { api } from '@/lib/api'
import { removeById, runFetch } from './crud'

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
}

export const useCollectionsStore = create<CollectionsState>((set) => ({
  collections: [],
  previews: {},
  loading: false,
  error: null,
  fetchCollections: () => runFetch(set, 'collections', () => api.collections.list()),
  addCollection: async (data) => {
    const collection = await api.collections.create(data)
    set(s => ({ collections: [...s.collections, { ...collection, nodeCount: 0 }] }))
  },
  updateCollection: async (id, data) => {
    const updated = await api.collections.update(id, data)
    set(s => ({
      collections: s.collections.map(c => (c.id === id ? { ...updated, nodeCount: c.nodeCount } : c)),
    }))
  },
  deleteCollection: async (id) => {
    await api.collections.remove(id)
    set(s => ({ collections: removeById(s.collections, id) }))
  },
  previewCollection: async (id) => {
    const nodes = await api.collections.preview(id)
    set(s => ({ previews: { ...s.previews, [id]: nodes } }))
    return nodes
  },
}))
