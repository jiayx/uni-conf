import type {
  ProxySource,
  SourceCreateInput,
  SourceCreateResult,
  SourceImportInput,
  SourceImportPreview,
  SourceRemoteRuleSetCandidate,
  ProxyNode,
  NodeCollection,
  NodeCollectionSummary,
  ProxyGroup,
  ProxyRule,
  RemoteRuleSet,
  RuleSetCatalog,
  RuleSetCatalogSnapshot,
  ExportConfig,
  ExportFormat,
  SourceRefreshResult,
  ExportResult,
  DashboardStats,
  AppSettings,
  AppSettingsPatch,
  PaginatedResponse,
  ApiErrorDetails,
  Workspace,
} from '@uni-conf/types'
import { parseContentDispositionFilename, type ExportDownloadFile } from '@/core/export/download-file'
import { getExportSubscriptionFilename, MAX_NODE_SEARCH_LENGTH } from '@uni-conf/shared'
import { getStoredApiKey } from './auth'
import { getActiveWorkspaceId } from './workspace'

const BASE = import.meta.env['VITE_API_URL'] ?? '/api'

type ExportConfigCreateInput = Omit<
  ExportConfig,
  'id' | 'token' | 'createdAt' | 'updatedAt' | 'name'
> & { name?: string }

export class UnauthorizedError extends Error {
  constructor() {
    super('Unauthorized')
    this.name = 'UnauthorizedError'
  }
}

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: string,
    public readonly requestId?: string,
    public readonly details?: ApiErrorDetails,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

type UnauthorizedListener = () => void
const unauthorizedListeners = new Set<UnauthorizedListener>()

export function onUnauthorized(listener: UnauthorizedListener): () => void {
  unauthorizedListeners.add(listener)
  return () => {
    unauthorizedListeners.delete(listener)
  }
}

function notifyUnauthorized(): void {
  for (const listener of unauthorizedListeners) listener()
}

interface RequestOptions {
  apiKey?: string
  notifyOnUnauthorized?: boolean
}

function authHeaders(apiKeyOverride?: string): Record<string, string> {
  const apiKey = apiKeyOverride !== undefined ? apiKeyOverride : getStoredApiKey()
  return {
    ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
    'X-Workspace-Id': getActiveWorkspaceId(),
  }
}

async function request<T>(method: string, path: string, body?: unknown, options?: RequestOptions): Promise<T> {
  const isFile = body instanceof Blob
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { 'Content-Type': isFile ? body.type : 'application/json', ...authHeaders(options?.apiKey) },
    body: isFile ? body : body != null ? JSON.stringify(body) : undefined,
  })
  if (res.status === 401) {
    if (options?.notifyOnUnauthorized !== false) notifyUnauthorized()
    throw new UnauthorizedError()
  }
  let json: { success: boolean; data?: T; error?: string; code?: string; details?: ApiErrorDetails }
  try {
    const value: unknown = await res.json()
    if (!value || typeof value !== 'object' || Array.isArray(value) || typeof (value as { success?: unknown }).success !== 'boolean') {
      throw new Error('invalid response')
    }
    json = value as typeof json
  } catch {
    throw new ApiError(
      'The server returned an invalid response',
      res.status,
      res.headers.get('X-UniConf-Error-Code') ?? 'invalid_api_response',
      res.headers.get('X-Request-Id') ?? undefined,
    )
  }
  if (!res.ok || !json.success) {
    throw new ApiError(
      json.error ?? 'Request failed',
      res.status,
      json.code ?? res.headers.get('X-UniConf-Error-Code') ?? undefined,
      res.headers.get('X-Request-Id') ?? undefined,
      json.details,
    )
  }
  return json.data as T
}

async function fetchRaw(path: string, init?: RequestInit): Promise<Response> {
  const res = await fetch(`${BASE}${path}`, { method: 'GET', headers: authHeaders(), ...init })
  if (res.status === 401) {
    notifyUnauthorized()
    throw new UnauthorizedError()
  }
  if (!res.ok) throw await toDownloadApiError(res)
  return res
}

const get = <T>(path: string, options?: RequestOptions) => request<T>('GET', path, undefined, options)
const post = <T>(path: string, body?: unknown, options?: RequestOptions) => request<T>('POST', path, body, options)
const put = <T>(path: string, body?: unknown, options?: RequestOptions) => request<T>('PUT', path, body, options)
const del = <T>(path: string, options?: RequestOptions) => request<T>('DELETE', path, undefined, options)
const seg = (value: string): string => encodeURIComponent(value)

function crudApi<T, TCreate, TUpdate = Partial<T>, TList = T, TCreateResult = T>(base: string) {
  return {
    list: (): Promise<TList[]> => get(base),
    create: (data: TCreate): Promise<TCreateResult> => post(base, data),
    update: (id: string, data: TUpdate): Promise<T> => put(`${base}/${seg(id)}`, data),
    remove: (id: string): Promise<void> => del(`${base}/${seg(id)}`),
  }
}

export interface NodeListParams {
  sourceId?: string
  protocol?: string
  country?: string
  countryCode?: string
  enabled?: boolean
  search?: string
  page?: number
  pageSize?: number
}

type NodeCreateFields = Omit<ProxyNode, 'id' | 'sourceId' | 'createdAt' | 'updatedAt'> & { sourceId?: string }
export type NodeCreateInput = (NodeCreateFields & { uri?: never }) | ({ uri: string } & Partial<NodeCreateFields>)

export interface BatchEnabledResult {
  ids: string[]
  enabled: boolean
  updatedCount: number
}
export type NodeBatchEnabledResult = BatchEnabledResult
export type RuleBatchEnabledResult = BatchEnabledResult

function buildNodeListQuery(params?: NodeListParams): string {
  if (!params) return ''
  const normalized: Record<string, string> = {}
  for (const [key, value] of Object.entries(params)) {
    if (value == null || key === 'country') continue
    if (key === 'search') {
      const search = String(value).trim().slice(0, MAX_NODE_SEARCH_LENGTH)
      if (search) normalized[key] = search
      continue
    }
    normalized[key] = String(value)
  }
  if (params.country && !params.countryCode) normalized['countryCode'] = params.country
  const search = new URLSearchParams(normalized).toString()
  return search ? `?${search}` : ''
}

const sources = {
  ...crudApi<ProxySource, SourceCreateInput, Partial<ProxySource>, ProxySource, SourceCreateResult>('/sources'),
  import: (data: SourceImportInput): Promise<SourceCreateResult> => post('/sources/import', data),
  previewImport: (data: SourceImportInput): Promise<SourceImportPreview> => post('/sources/import/preview', data),
  refresh: (id: string): Promise<SourceRefreshResult> => post(`/sources/${seg(id)}/refresh`),
  listRuleSets: (id: string): Promise<SourceRemoteRuleSetCandidate[]> => get(`/sources/${seg(id)}/rule-sets`),
}

const workspaces = {
  list: (): Promise<Workspace[]> => get('/workspaces'),
  create: (name: string): Promise<Workspace> => post('/workspaces', { name }),
  update: (id: string, name: string): Promise<Workspace> => put(`/workspaces/${seg(id)}`, { name }),
  remove: (id: string): Promise<void> => del(`/workspaces/${seg(id)}`),
}

const nodes = {
  listAll: (params?: Omit<NodeListParams, 'page' | 'pageSize'>): Promise<ProxyNode[]> => listAllNodes(params),
  listPage: (params?: NodeListParams): Promise<PaginatedResponse<ProxyNode>> => get(`/nodes${buildNodeListQuery(params)}`),
  get: (id: string): Promise<ProxyNode> => get(`/nodes/${seg(id)}`),
  getUri: (id: string): Promise<{ uri: string }> => get(`/nodes/${seg(id)}/uri`),
  create: (data: NodeCreateInput): Promise<ProxyNode> => post('/nodes', data),
  update: (id: string, data: Partial<ProxyNode>): Promise<ProxyNode> => put(`/nodes/${seg(id)}`, data),
  setEnabled: (ids: string[], enabled: boolean): Promise<BatchEnabledResult> => put('/nodes/batch-enabled', { ids, enabled }),
  remove: (id: string): Promise<void> => del(`/nodes/${seg(id)}`),
}

async function listAllNodes(params?: Omit<NodeListParams, 'page' | 'pageSize'>): Promise<ProxyNode[]> {
  const pageSize = 200
  const firstPage = await nodes.listPage({ ...params, page: 1, pageSize })
  const items = [...firstPage.items]
  for (let page = 2; items.length < firstPage.total; page += 1) {
    const nextPage = await nodes.listPage({ ...params, page, pageSize })
    if (nextPage.items.length === 0) break
    items.push(...nextPage.items)
  }
  return items
}

type CollectionCreateInput = Omit<NodeCollection, 'id' | 'createdAt' | 'updatedAt'>
type CollectionGroupType = Extract<ProxyGroup['type'], 'select' | 'url-test' | 'fallback'>

const collections = {
  ...crudApi<NodeCollection, CollectionCreateInput, Partial<NodeCollection>, NodeCollectionSummary>('/collections'),
  createWithGroup: (
    collection: CollectionCreateInput,
    groupType: CollectionGroupType,
  ): Promise<{ collection: NodeCollection; group: ProxyGroup }> =>
    post('/collections/with-group', { collection, groupType }),
  updateWithGroup: (
    id: string,
    collection: Partial<NodeCollection>,
    groupType: CollectionGroupType,
  ): Promise<{ collection: NodeCollection; group: ProxyGroup }> =>
    put(`/collections/${seg(id)}/with-group`, { collection, groupType }),
  preview: async (id: string): Promise<ProxyNode[]> =>
    (await get<{ collectionId: string; nodes: ProxyNode[]; total: number }>(`/collections/${seg(id)}/preview`)).nodes,
}

const groups = {
  ...crudApi<ProxyGroup, Omit<ProxyGroup, 'id' | 'createdAt' | 'updatedAt'>>('/groups'),
  reorder: (orderedIds: string[]): Promise<ProxyGroup[]> => post('/groups/reorder', { ids: orderedIds }),
}

const rules = {
  ...crudApi<ProxyRule, Omit<ProxyRule, 'id' | 'createdAt' | 'updatedAt'>>('/rules'),
  setEnabled: (ids: string[], enabled: boolean): Promise<BatchEnabledResult> => put('/rules/batch-enabled', { ids, enabled }),
  reorder: (orderedIds: string[]): Promise<ProxyRule[]> => post('/rules/reorder', { ids: orderedIds }),
  batchCreate: (data: Omit<ProxyRule, 'id' | 'createdAt' | 'updatedAt'>[]): Promise<ProxyRule[]> => post('/rules/batch', { rules: data }),
}

const remoteRuleSets = crudApi<RemoteRuleSet, Omit<RemoteRuleSet, 'id' | 'createdAt' | 'updatedAt'>>('/remote-rule-sets')

const exportConfigCrud = crudApi<ExportConfig, ExportConfigCreateInput>('/export/configs')
const exportFormatPath = (action: 'preview' | 'download', format: ExportFormat, configId?: string): string =>
  `/export/${action}/${format}${configId ? `?configId=${encodeURIComponent(configId)}` : ''}`

const exportApi = {
  listConfigs: exportConfigCrud.list,
  createConfig: exportConfigCrud.create,
  updateConfig: exportConfigCrud.update,
  deleteConfig: exportConfigCrud.remove,
  resetToken: (id: string): Promise<ExportConfig> => post(`/export/configs/${seg(id)}/reset-token`),
  previewFormat: (format: ExportFormat, configId?: string): Promise<ExportResult> => get(exportFormatPath('preview', format, configId)),
  downloadFormat: async (format: ExportFormat, configId?: string): Promise<ExportDownloadFile> => {
    const res = await fetchRaw(exportFormatPath('download', format, configId))
    return {
      blob: await res.blob(),
      filename: parseContentDispositionFilename(res.headers.get('content-disposition'), getExportSubscriptionFilename(format)),
    }
  },
}

async function toDownloadApiError(res: Response): Promise<ApiError> {
  let message = 'Download failed'
  let responseCode: string | undefined
  if ((res.headers.get('content-type') ?? '').includes('application/json')) {
    try {
      const json = await res.json() as { error?: string; code?: string }
      if (json.error) message = json.error
      responseCode = json.code
    } catch {
      // Keep the generic download error.
    }
  } else {
    message = (await res.text()).replace(/^#\s*/, '').trim() || message
  }
  return new ApiError(
    message,
    res.status,
    responseCode ?? res.headers.get('X-UniConf-Error-Code') ?? undefined,
    res.headers.get('X-Request-Id') ?? undefined,
  )
}

const settingsApi = {
  get: (): Promise<AppSettings> => get('/settings'),
  update: (data: AppSettingsPatch): Promise<AppSettings> => put('/settings', data),
  exportData: async (): Promise<Blob> => (await fetchRaw('/data/export', { cache: 'no-store' })).blob(),
  validateImportData: (data: unknown): Promise<{
    version: number
    totalRows: number
    tables: Record<string, number>
    containsSensitiveData: boolean
  }> => post('/data/import/validate', data),
  importData: (data: unknown): Promise<void> => post('/data/import', data),
  clearData: (): Promise<void> => del('/data'),
}

export const api = {
  system: { initialize: (): Promise<{ initialized: true }> => post('/initialize') },
  workspaces,
  sources,
  ruleSetCatalogs: {
    getQuixotic: (): Promise<RuleSetCatalog> => get('/rule-set-catalogs/quixotic'),
    refresh: (): Promise<RuleSetCatalogSnapshot | RuleSetCatalog> => post('/rule-set-catalogs/refresh'),
  },
  nodes,
  collections,
  groups,
  rules,
  remoteRuleSets,
  export: exportApi,
  dashboard: { stats: (): Promise<DashboardStats> => get('/dashboard/stats') },
  settings: settingsApi,
  auth: {
    check: (apiKey?: string): Promise<{ ok: boolean }> =>
      get('/auth/check', { apiKey, notifyOnUnauthorized: false }),
  },
}
