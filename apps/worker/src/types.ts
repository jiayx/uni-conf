export interface Env {
  DB: D1Database;
  KV: KVNamespace;
  ENVIRONMENT: string;
  API_KEY?: string;
  GITHUB_TOKEN?: string;
}
