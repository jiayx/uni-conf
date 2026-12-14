import { Hono } from 'hono'
import type { Env } from '../types'
import {
  getRuleSetCatalogSnapshot,
  refreshRuleSetCatalogSnapshot,
  refreshRuleSetCatalogSnapshotIfDue,
} from '../services/rule-set-catalogs'

const app = new Hono<{ Bindings: Env }>()

app.get('/', async (c) => {
  const snapshot = await getRuleSetCatalogSnapshot(c.env.KV)
  return c.json({ success: true, data: snapshot })
})

app.post('/refresh', async (c) => {
  try {
    const snapshot = await refreshRuleSetCatalogSnapshot(c.env)
    return c.json({ success: true, data: snapshot })
  } catch (error) {
    return c.json({
      success: false,
      code: 'catalog_refresh_failed',
      error: error instanceof Error ? error.message : 'Rule catalog refresh failed',
    }, 422)
  }
})

app.get('/quixotic', async (c) => {
  try {
    const current = await getRuleSetCatalogSnapshot(c.env.KV)
    const catalog = current.catalogs.find(item => item.id === 'quixotic')
    if (!catalog) throw new Error('Quixotic catalog is unavailable')
    try {
      c.executionCtx.waitUntil(refreshRuleSetCatalogSnapshotIfDue(c.env).catch(() => null))
    } catch {
      // No ExecutionContext in unit test environments.
    }
    return c.json({ success: true, data: catalog })
  } catch (error) {
    return c.json({
      success: false,
      code: 'catalog_refresh_failed',
      error: error instanceof Error ? error.message : 'Rule catalog refresh failed',
    }, 422)
  }
})

export default app
