import { create } from 'zustand'
import { ApiError } from '@/lib/api'
import i18n from '@/i18n'
import type { ResourceDependencyDetail } from '@uni-conf/types'

export type ToastVariant = 'success' | 'warning' | 'error'

export interface ToastItem {
  id: string
  variant: ToastVariant
  message: string
  diagnostic?: string
  dependencies?: ResourceDependencyDetail[]
  durationMs: number
}

interface ToastState {
  items: ToastItem[]
  push: (item: Omit<ToastItem, 'id'>) => string
  dismiss: (id: string) => void
  clear: () => void
}

const MAX_TOASTS = 4
let nextId = 1

export const useToastStore = create<ToastState>((set) => ({
  items: [],
  push: (item) => {
    const id = `toast-${nextId++}`
    set((state) => ({ items: [...state.items.slice(-(MAX_TOASTS - 1)), { ...item, id }] }))
    return id
  },
  dismiss: (id) => set((state) => ({ items: state.items.filter((item) => item.id !== id) })),
  clear: () => set({ items: [] }),
}))

export function formatErrorMessage(error: unknown): string {
  if (typeof error === 'string' && error.trim()) return error
  if (error instanceof Error && error.message) return error.message
  return i18n.t('common.error')
}

export const toast = {
  success(message: string, durationMs = 3500): string {
    return useToastStore.getState().push({ variant: 'success', message, durationMs })
  },
  warning(message: string, durationMs = 5000): string {
    return useToastStore.getState().push({ variant: 'warning', message, durationMs })
  },
  error(error: unknown, durationMs = 7000): string {
    const message = formatErrorMessage(error)
    const diagnostic = error instanceof ApiError && error.requestId
      ? [error.code, error.requestId].filter(Boolean).join(' · ')
      : undefined
    const dependencies = error instanceof ApiError && error.details?.dependencies?.length
      ? error.details.dependencies
      : undefined
    return useToastStore.getState().push({ variant: 'error', message, diagnostic, dependencies, durationMs })
  },
  dismiss(id: string): void {
    useToastStore.getState().dismiss(id)
  },
  clear(): void {
    useToastStore.getState().clear()
  },
}
