#!/usr/bin/env node
// One-off GitHub archive entry. The published CLI has its own compiled entry.
import { registerSources } from './source-loader.mjs'

const hooks = registerSources()
try { await import('../packages/cli/src/main.ts') }
finally { hooks?.deregister() }
