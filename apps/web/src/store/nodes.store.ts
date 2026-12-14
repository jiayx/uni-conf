import { create } from 'zustand'
import type { ProxyNode } from '@uni-conf/types'
import { api, type NodeCreateInput, type NodeListParams } from '@/lib/api'
import { applyBatchEnabled, nextFetchSequence, removeById, replaceById, runFetch } from './crud'

interface NodesState {
  nodes: ProxyNode[]
  loading: boolean
  error: unknown | null
  fetchNodes: (params?: NodeListParams) => Promise<void>
  addNode: (data: NodeCreateInput) => Promise<void>
  updateNode: (id: string, data: Partial<ProxyNode>) => Promise<void>
  setNodesEnabled: (ids: string[], enabled: boolean) => Promise<void>
  deleteNode: (id: string) => Promise<void>
  reset: () => void
}

export const useNodesStore = create<NodesState>((set) => ({
  nodes: [],
  loading: false,
  error: null,
  fetchNodes: (params) => runFetch(set, 'nodes', () => api.nodes.listAll(params)),
  addNode: async (data) => {
    const node = await api.nodes.create(data)
    set(s => ({ nodes: [...s.nodes, node] }))
  },
  updateNode: async (id, data) => {
    const updated = await api.nodes.update(id, data)
    set(s => ({ nodes: replaceById(s.nodes, id, updated) }))
  },
  setNodesEnabled: async (ids, enabled) => {
    const result = await api.nodes.setEnabled(ids, enabled)
    set(s => ({ nodes: applyBatchEnabled(s.nodes, result) }))
  },
  deleteNode: async (id) => {
    await api.nodes.remove(id)
    set(s => ({ nodes: removeById(s.nodes, id) }))
  },
  reset: () => {
    nextFetchSequence(set, 'nodes')
    set({ nodes: [], loading: false, error: null })
  },
}))
