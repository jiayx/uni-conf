export {
  MAINSTREAM_PROXY_PROTOCOLS,
  MIHOMO_TYPE_TO_PROTOCOL,
  PROXY_PROTOCOL_REGISTRY,
  PROTOCOL_FORM_FIELDS,
  SINGBOX_TYPE_TO_PROTOCOL,
  URI_SCHEME_TO_PROTOCOL,
} from './protocols';
export type {
  MainstreamProxyProtocol,
  ProtocolFieldDefinition,
  ProtocolFieldOption,
  ProtocolFieldType,
  ProxyProtocol,
} from './protocols';
import type { ProxyProtocol } from './protocols';

export type SourceFormat = 'clash' | 'mihomo' | 'singbox' | 'base64' | 'surge' | 'loon' | 'quantumultx' | 'shadowrocket' | 'raw' | 'auto';
export type SourceType = 'url' | 'manual' | 'file' | 'clipboard';
export type ExportFormat = 'mihomo' | 'singbox' | 'loon' | 'surge' | 'shadowrocket' | 'quantumultx' | 'stash' | 'egern' | 'nodes_base64' | 'nodes_raw';
export type GroupType = 'select' | 'url-test' | 'fallback' | 'load-balance' | 'direct' | 'reject';
export type RuleType =
  | 'DOMAIN' | 'DOMAIN-SUFFIX' | 'DOMAIN-KEYWORD' | 'DOMAIN-REGEX'
  | 'IP-CIDR' | 'IP-CIDR6' | 'IP-ASN' | 'GEOIP' | 'GEOSITE'
  | 'PROCESS-NAME' | 'PROCESS-PATH' | 'PORT' | 'SRC-PORT' | 'SRC-IP-CIDR'
  | 'PROTOCOL' | 'NETWORK' | 'IN-TYPE' | 'RULE-SET' | 'SCRIPT' | 'MATCH';
export type CompatibilityLevel = 'full' | 'partial' | 'convert' | 'unsupported';

// ============================================================
// Core Data Models
// ============================================================

export interface Workspace {
  id: string;
  name: string;
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ProxySource {
  id: string;
  name: string;
  type: SourceType;
  url?: string;
  format: SourceFormat;
  enabled: boolean;
  nodeCount: number;
  lastUpdated?: string; // ISO string
  lastRefreshError?: string;
  updateInterval?: number; // minutes, 0 = use global auto-refresh interval
  userAgent?: string;
  notes?: string;
  tags: string[];
  groups: SourceNodeGroup[];
  rawContent?: string;
  // Subscription info (from subscription-userinfo header)
  uploadBytes?: number;
  downloadBytes?: number;
  totalBytes?: number;
  expireTime?: number; // Unix timestamp
  createdAt: string;
  updatedAt: string;
}

export interface SourceNodeGroup {
  name: string;
  type?: string;
  memberNames: string[];
}

export interface NormalizedProxyConfig {
  protocol: ProxyProtocol;
  server: string;
  port: number;
  // Common fields
  password?: string;
  uuid?: string;
  // TLS
  tls?: boolean;
  sni?: string;
  skipCertVerify?: boolean;
  // Transport
  network?: 'tcp' | 'ws' | 'http' | 'h2' | 'grpc' | 'quic';
  wsPath?: string;
  wsHeaders?: Record<string, string>;
  // Protocol specific (stored as opaque object)
  extra: Record<string, unknown>;
}

export interface ProxyNode {
  id: string;
  sourceId: string;
  name: string;
  protocol: ProxyProtocol;
  server: string;
  port: number;
  country?: string;
  countryCode?: string; // ISO 3166-1 alpha-2
  enabled: boolean;
  tags: string[];
  notes?: string;
  rawConfig: Record<string, unknown>;
  parsedConfig: NormalizedProxyConfig;
  isManual: boolean;
  createdAt: string;
  updatedAt: string;
}

export type FilterOperator = 'contains' | 'not_contains' | 'regex' | 'not_regex' | 'equals' | 'not_equals' | 'in' | 'not_in';

export interface NodeFilter {
  id: string;
  field: 'name' | 'server' | 'protocol' | 'country' | 'countryCode' | 'tag' | 'sourceId';
  operator: FilterOperator;
  value: string | string[];
  enabled: boolean;
}

export type DedupStrategy = 'name' | 'server_port' | 'protocol_server_port' | 'full_config';

export type SortStrategy = 'country' | 'name' | 'source' | 'protocol' | 'manual';

export interface NodeCollection {
  id: string;
  name: string;
  sourceIds: string[]; // empty = all sources
  emptySelection?: boolean; // explicit selection whose last member was deleted
  nodeIds: string[]; // explicit node selection (for manual picks)
  filters: NodeFilter[];
  dedup: DedupStrategy;
  sort: SortStrategy;
  enabled: boolean;
  notes?: string;
  createdAt: string;
  updatedAt: string;
}

export interface NodeCollectionSummary extends NodeCollection {
  nodeCount: number;
}

export interface ProxyGroup {
  id: string;
  name: string;
  type: GroupType;
  collectionIds: string[];
  groupIds: string[]; // nested groups
  builtins: ('DIRECT' | 'REJECT')[];
  testUrl?: string;
  interval?: number; // seconds
  tolerance?: number;
  lazy?: boolean;
  enabled: boolean;
  order: number;
  isBuiltin: boolean; // fixed built-in groups (PROXY, AI, etc.)
  outletRef?: string; // stable reference for routing outlet preferences
  createdAt: string;
  updatedAt: string;
}

export interface ClientCompatibility {
  client: ExportFormat;
  level: CompatibilityLevel;
  note?: string;
}

export interface ProxyRule {
  id: string;
  name?: string;
  type: RuleType;
  payload: string;
  noResolve?: boolean;
  targetGroupId: string;
  enabled: boolean;
  order: number;
  notes?: string;
  compatibility: ClientCompatibility[];
  createdAt: string;
  updatedAt: string;
}

export type RuleSetFormat = 'mrs' | 'clash' | 'mihomo' | 'singbox' | 'surge' | 'loon' | 'shadowrocket' | 'quantumultx' | 'egern' | 'stash' | 'text';

export type RuleSetBehavior = 'domain' | 'ipcidr' | 'classical';

export type RemoteRuleSetSourceOverrideTarget = Exclude<ExportFormat, 'nodes_base64' | 'nodes_raw'>;
export type RemoteRuleSetSourceOverrides = Partial<Record<RemoteRuleSetSourceOverrideTarget, string>>;

export interface SourceRemoteRuleSetCandidate {
  key: string;
  name: string;
  url: string;
  format: RuleSetFormat;
  behavior: RuleSetBehavior;
  updateInterval: number;
  upstreamTarget?: string;
  referenced: boolean;
}

export interface RuleSetCatalogItemSource {
  sourceId: string;
  url: string;
  format: RuleSetFormat;
  behavior: RuleSetBehavior;
  default: boolean;
  nativeFor: RemoteRuleSetSourceOverrideTarget[];
}

export interface RuleSetCatalogItem {
  id: string;
  name: string;
  category?: string;
  suggestedTarget?: string;
  provisioning?: 'foundation' | 'scenario' | 'optional';
  sortOrder?: number;
  activeForUnmatchedPolicies?: UnmatchedTrafficPolicy[];
  sources: RuleSetCatalogItemSource[];
}

export interface RuleSetCatalog {
  id: string;
  name: string;
  repositoryUrl: string;
  branch: string;
  items: RuleSetCatalogItem[];
  commitSha?: string;
  syncedAt: string;
}

export interface RuleSetCatalogSnapshot {
  schemaVersion: 1;
  generatedAt: string;
  catalogs: RuleSetCatalog[];
}

export interface RemoteRuleSet {
  id: string;
  name: string;
  url: string;
  format: RuleSetFormat;
  behavior: RuleSetBehavior;
  presetSource?: string;
  presetId?: string;
  sourceOverrides: RemoteRuleSetSourceOverrides;
  defaultTargetGroupId?: string;
  targetOverrideGroupId?: string | null;
  targetGroupId: string;
  updateInterval: number; // hours
  enabled: boolean;
  sortOrder: number;
  lastUpdated?: string;
  notes?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ExportConfig {
  id: string;
  workspaceId?: string;
  name: string;
  format: ExportFormat;
  token: string; // for /sub/:token/:format URLs
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export type Language = 'zh' | 'en';
export type ThemePreference = 'system' | 'light' | 'dark';
export type UnmatchedTrafficPolicy = 'proxy' | 'direct';
export type RoutingPolicyScenarioId = 'ai' | 'development' | 'streaming' | 'communication' | 'gaming' | 'finance' | 'brokerage' | 'diagnostics' | 'platform';
export interface ExportDnsPolicy {
  additionalRealIpDomains: string[];
}
export type ExportNodeNamingMode = 'original' | 'smart';
export type AutoNodeGroupType = 'select' | 'url-test' | 'fallback';

export interface AppSettings {
  language: Language;
  theme: ThemePreference;
  unmatchedTrafficPolicy: UnmatchedTrafficPolicy;
  routingPolicyScenarios: RoutingPolicyScenarioId[];
  routingOutletPreferences?: Record<string, string>;
  exportNodeNamingMode: ExportNodeNamingMode;
  dnsRealIpDomains: string[];
  enableAutoRefresh: boolean;
  autoRefreshInterval: number; // minutes
  autoNodeGroupsEnabled: boolean;
  autoNodeGroupTypes: AutoNodeGroupType[];
  autoNodeGroupKeys?: string[];
  autoNodeGroupIncludeFlag: boolean;
}

export type AppSettingsPatch = Partial<Omit<AppSettings, 'routingOutletPreferences' | 'autoNodeGroupKeys'>> & {
  routingOutletPreferences?: Record<string, string> | null;
  autoNodeGroupKeys?: string[] | null;
};

// ============================================================
// API Request/Response Types
// ============================================================

export interface PaginatedResponse<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export interface SourceRefreshResult {
  sourceId: string;
  success: boolean;
  nodeCount: number;
  addedCount: number;
  updatedCount?: number;
  removedCount: number;
  excludedCount?: number;
  skippedExistingCount?: number;
  sourceGroupCount?: number;
  format?: string;
  error?: string;
}

export type SourceCreateInput = Omit<
  ProxySource,
  'id' | 'name' | 'type' | 'format' | 'enabled' | 'nodeCount' | 'tags' | 'groups' | 'rawContent' | 'createdAt' | 'updatedAt'
> & {
  name?: string;
  type?: SourceType;
  format?: SourceFormat;
  enabled?: boolean;
  tags?: string[];
  refreshAfterCreate?: boolean;
};

export interface SourceImportInput {
  name?: string;
  content: string;
  format?: SourceFormat;
  notes?: string;
  tags?: string[];
  nodeImportMode?: 'all' | 'new-only';
}

export interface SourceImportPreview {
  detectedFormat: SourceFormat;
  nodeCount: number;
  excludedCount: number;
  issues?: SourceParseIssue[];
  nodes: Array<Pick<ProxyNode, 'name' | 'protocol' | 'server' | 'port' | 'country' | 'countryCode' | 'tags'>>;
}

export interface SourceParseIssue {
  code: 'subscription-info' | 'unsupported-protocol' | 'missing-required-field';
  name: string;
  protocol: ProxyProtocol;
  fields?: string[];
}

export interface SourceCreateResult {
  source: ProxySource;
  refresh?: SourceRefreshResult;
  refreshError?: string;
}

export interface ExportResult {
  format: ExportFormat;
  capabilityProfile: ExportCapabilityProfile;
  content: string;
  contentType: string;
  warnings: CompatibilityWarning[];
  readiness: ExportDownloadReadiness;
}

export interface ExportCapabilityProfile {
  id: 'uni-conf-exporter';
  revision: number;
  format: ExportFormat;
}

export interface ExportDownloadReadiness {
  ready: boolean;
  blockingWarnings: CompatibilityWarning[];
}

export interface ExportArtifactValidationIssue {
  code: string;
  path?: string;
  message: string;
  messageEn: string;
}

export interface ExportArtifactValidationResult {
  format: ExportFormat;
  kind: 'yaml' | 'json' | 'ini' | 'subscription';
  valid: boolean;
  issues: ExportArtifactValidationIssue[];
}

export interface CompatibilityWarning {
  /** Stable diagnostic identifier for filtering, analytics, and support. */
  code?: string;
  ruleId?: string;
  groupId?: string;
  nodeId?: string;
  client: ExportFormat;
  level: CompatibilityLevel;
  message: string;
  messageEn: string;
  remediation?: CompatibilityWarningRemediation;
  transformation?: CompatibilityTransformation;
}

export interface CompatibilityTransformation {
  resource: 'rule' | 'remote-rule-set';
  action: 'convert' | 'skip' | 'degrade' | 'omit-option' | 'reorder' | 'block';
  source: string;
  target?: string;
  convertedCount?: number;
  skippedCount?: number;
  reason?: string;
}

export type CompatibilityWarningRemediation =
  | { target: 'sources' | 'nodes' | 'collections' | 'groups' | 'rules' | 'remote-rule-sets' | 'export'; id?: string }
  | { target: 'settings'; section: 'dns' };

export type ResourceDependencyType = 'policy-group' | 'rule' | 'remote-rule-set' | 'routing-outlet-preference';

export interface ResourceDependency {
  type: ResourceDependencyType;
  id?: string;
  name?: string;
}

export interface ResourceDependencyDetail extends ResourceDependency {
  remediation?: CompatibilityWarningRemediation;
}

export interface ApiErrorDetails {
  dependencies?: ResourceDependencyDetail[];
}

// ============================================================
// Dashboard Stats
// ============================================================

export interface DashboardSourceSummary {
  id: string;
  name: string;
  type: SourceType;
  enabled: boolean;
  nodeCount: number;
  lastUpdated?: string;
  lastRefreshError?: string;
}

export interface DashboardStats {
  sourceCount: number;
  sourceRefreshFailureCount?: number;
  nodeCount: number;
  enabledNodeCount: number;
  collectionCount: number;
  groupCount: number;
  ruleCount: number;
  enabledRemoteRuleSetCount?: number;
  exportConfigCount: number;
  defaultExportToken?: string;
  defaultExportName?: string;
  defaultExportFormat?: ExportFormat;
  defaultExportEnabled?: boolean;
  lastRefreshedAt?: string;
  unmatchedTrafficPolicy?: UnmatchedTrafficPolicy;
  activeScenarioCount?: number;
  sources?: DashboardSourceSummary[];
}
