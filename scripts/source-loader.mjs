// Read the tagged toolkit directly. Never resolve TypeScript from the user's project.
import { readFileSync } from 'node:fs'
import * as modules from 'node:module'

const root = new URL('../packages/', import.meta.url).href
const fixture = new URL('../tests/protocol-samples.ts', import.meta.url).href
const owned = url => url.startsWith(root) &&
  /^(?:core|bridge|shield|cli)\/src\/[\w-]+\.ts$/.test(url.slice(root.length))

export function resolve(specifier, context, next) {
  if (!owned(context.parentURL ?? '') || specifier.startsWith('node:')) return next(specifier, context)
  if (!specifier.startsWith('.') || !specifier.endsWith('.js')) throw Error('Unexpected toolkit import')
  const url = new URL(specifier.slice(0, -3) + '.ts', context.parentURL).href
  if (!owned(url)) throw Error('Unexpected toolkit path')
  return { url, shortCircuit: true }
}

export function load(url, context, next) {
  if (!owned(url) && url !== fixture) return next(url, context)
  // Node's native TS support intentionally excludes the npm cache's node_modules tree.
  if (process.features.typescript && !url.includes('/node_modules/')) return next(url, context)
  const source = modules.stripTypeScriptTypes(readFileSync(new URL(url), 'utf8'))
  return { format: 'module', source, shortCircuit: true }
}

// registerHooks arrived after Node 22.13. The older async hook lives in its own worker.
export function registerSources() {
  if (typeof modules.registerHooks === 'function') return modules.registerHooks({ resolve, load })
  modules.register(import.meta.url)
}
