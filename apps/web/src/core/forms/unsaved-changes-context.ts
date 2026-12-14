import { createContext } from 'react'

export type DirtyRegistration = (id: symbol, dirty: boolean) => void

export interface UnsavedChangesContextValue {
  register: DirtyRegistration
  hasDirtyForms: boolean
}

export const UnsavedChangesContext = createContext<UnsavedChangesContextValue | null>(null)
