import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const root = path.resolve(import.meta.dirname, '..')
const protocolsSource = fs.readFileSync(path.join(root, 'src/protocols.ts'), 'utf8')
const singboxSchema = JSON.parse(fs.readFileSync(path.join(root, 'schemas/sing-box.json'), 'utf8'))
const mihomoSchemaPath = path.join(
  path.dirname(require.resolve('meta-json-schema/package.json')),
  'schemas/meta-json-schema.json',
)
const mihomoSchema = JSON.parse(fs.readFileSync(mihomoSchemaPath, 'utf8'))

function findConstType(schema) {
  const type = schema?.properties?.type
  if (typeof type?.const === 'string') return type.const
  if (Array.isArray(type?.enum) && typeof type.enum[0] === 'string') return type.enum[0]
  for (const key of ['allOf', 'anyOf', 'oneOf']) {
    for (const entry of schema?.[key] ?? []) {
      const nested = findConstType(entry)
      if (nested) return nested
    }
  }
  return undefined
}

const singboxOutbounds = new Set(singboxSchema.$defs.Outbound.oneOf.map(findConstType).filter(Boolean))
const singboxEndpoints = new Set(singboxSchema.$defs.Endpoint.oneOf.map(findConstType).filter(Boolean))
const mihomoProxies = new Set((mihomoSchema.definitions?.proxies?.items?.anyOf ?? []).map(findConstType).filter(Boolean))

const registrySource = protocolsSource.match(/export const PROXY_PROTOCOL_REGISTRY = \{([\s\S]*?)\n\} as const/)?.[1]
if (!registrySource) throw new Error('Unable to locate PROXY_PROTOCOL_REGISTRY')

const missing = []
for (const [, protocol, body] of registrySource.matchAll(/\n  ([a-z0-9]+): \{([^\n]*|[\s\S]*?\n  )\}/g)) {
  const singboxType = body.match(/singboxType: '([^']+)'/)?.[1]
  const singboxEndpointType = body.match(/singboxEndpointType: '([^']+)'/)?.[1]
  const mihomoType = body.match(/mihomoType: '([^']+)'/)?.[1]

  if (singboxType && !singboxOutbounds.has(singboxType)) {
    missing.push(`${protocol}: sing-box type "${singboxType}" is not present in schema`)
  }
  if (singboxEndpointType && !singboxEndpoints.has(singboxEndpointType)) {
    missing.push(`${protocol}: sing-box endpoint type "${singboxEndpointType}" is not present in schema`)
  }
  if (mihomoType && !mihomoProxies.has(mihomoType)) {
    missing.push(`${protocol}: mihomo type "${mihomoType}" is not present in schema`)
  }
}

if (missing.length > 0) {
  console.error(missing.join('\n'))
  process.exit(1)
}

console.log('Protocol metadata is consistent with the registry.')
