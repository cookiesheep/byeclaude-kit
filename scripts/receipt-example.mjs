import { mkdirSync, writeFileSync } from 'node:fs'
import { receiptSvg } from '../packages/cli/dist/cli/src/receipt.js'

// This is an illustration, never a migration report or a signed data point.
const sample = { sessions:12, skills:4, mcp:2, memoryChars:18360, coveredLines:720 }
mkdirSync('docs', { recursive:true })
writeFileSync('docs/receipt.svg', receiptSvg(sample, 'preview') + '\n')
