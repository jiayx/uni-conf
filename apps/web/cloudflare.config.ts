import { bindings, defineConfig, triggers } from 'cf/config'

const LOCAL_D1_DATABASE_ID = '11111111-1111-4111-8111-111111111111'

export default defineConfig(({ mode }) => {
  const isProduction = mode === 'production'
  const dbId = process.env.CLOUDFLARE_D1_DATABASE_ID?.trim()
  const kvId = process.env.CLOUDFLARE_KV_NAMESPACE_ID?.trim()

  return {
    worker: {
      name: 'uni-conf',
      entrypoint: '../worker/src/index.ts',
      compatibilityDate: '2026-06-23',
      compatibilityFlags: ['nodejs_compat', 'global_fetch_strictly_public'],
      assets: {
        notFoundHandling: 'single-page-application',
        runWorkerFirst: ['/api/*', '/sub/*'],
      },
      triggers: [triggers.scheduled({ schedule: '*/5 * * * *' })],
      env: {
        ENVIRONMENT: bindings.text(isProduction ? 'production' : 'development'),
        DB: bindings.d1(
          isProduction
            ? dbId
              ? { name: 'uni-conf-db', id: dbId }
              : { name: 'uni-conf-db' }
            : { name: 'uni-conf-db', id: LOCAL_D1_DATABASE_ID },
        ),
        KV: bindings.kv(isProduction ? (kvId ? { id: kvId } : {}) : { id: 'local' }),
      },
    },
  }
})
