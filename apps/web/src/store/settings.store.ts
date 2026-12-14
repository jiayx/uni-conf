import { create } from 'zustand'
import { createJSONStorage, persist, type StateStorage } from 'zustand/middleware'
import { DEFAULT_AUTO_REFRESH_INTERVAL_MINUTES, DEFAULT_ROUTING_POLICY_SCENARIOS } from '@uni-conf/shared'
import type { AppSettings, ThemePreference } from '@uni-conf/types'
import { getActiveWorkspaceId } from '@/lib/workspace'

export const DEFAULT_SETTINGS_STATE: AppSettings = {
  language: 'zh',
  theme: 'system',
  unmatchedTrafficPolicy: 'proxy',
  routingPolicyScenarios: [...DEFAULT_ROUTING_POLICY_SCENARIOS],
  exportNodeNamingMode: 'original',
  dnsRealIpDomains: [],
  enableAutoRefresh: true,
  autoRefreshInterval: DEFAULT_AUTO_REFRESH_INTERVAL_MINUTES,
  autoNodeGroupsEnabled: true,
  autoNodeGroupTypes: ['url-test'],
  autoNodeGroupIncludeFlag: true,
}

const workspaceScopedStorage: StateStorage = {
  getItem: (name) => {
    try {
      return localStorage.getItem(`${name}:${getActiveWorkspaceId()}`)
    } catch {
      return null
    }
  },
  setItem: (name, value) => {
    try {
      localStorage.setItem(`${name}:${getActiveWorkspaceId()}`, value)
    } catch {
      // Ignore storage quota or private mode errors.
    }
  },
  removeItem: (name) => {
    try {
      localStorage.removeItem(`${name}:${getActiveWorkspaceId()}`)
    } catch {
      // Ignore storage errors.
    }
  },
}

interface SettingsState extends AppSettings {
  applySettings: (settings: AppSettings) => void
  applyTheme: (theme: ThemePreference) => void
  reset: () => void
}

export const useSettingsStore = create<SettingsState>()(
  persist(
    (set, get) => ({
      ...DEFAULT_SETTINGS_STATE,

      applySettings: (settings) => {
        set({
          ...DEFAULT_SETTINGS_STATE,
          ...settings,
          routingOutletPreferences: settings.routingOutletPreferences,
          autoNodeGroupKeys: settings.autoNodeGroupKeys,
        })
        get().applyTheme(settings.theme)
      },

      applyTheme: (theme) => {
        const html = document.documentElement
        const prev = html.getAttribute('data-theme')
        const next = theme === 'system' ? null : theme
        if (prev === next) return

        html.classList.add('theme-switching')
        if (next === null) {
          html.removeAttribute('data-theme')
        } else {
          html.setAttribute('data-theme', next)
        }
        if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
          window.getComputedStyle(html).getPropertyValue('background-color')
        }
        if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
          window.requestAnimationFrame(() => {
            html.classList.remove('theme-switching')
          })
        } else {
          html.classList.remove('theme-switching')
        }
      },

      reset: () => {
        set({
          ...DEFAULT_SETTINGS_STATE,
          routingPolicyScenarios: [...DEFAULT_ROUTING_POLICY_SCENARIOS],
          routingOutletPreferences: undefined,
          autoNodeGroupKeys: undefined,
        })
        get().applyTheme(DEFAULT_SETTINGS_STATE.theme)
      },
    }),
    {
      name: 'uni-conf-settings',
      storage: createJSONStorage(() => workspaceScopedStorage),
    },
  ),
)
