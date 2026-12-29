import { mkdirSync, writeFileSync } from 'node:fs'
import { receiptSvg } from '../packages/cli/dist/cli/src/receipt.js'
import { receiptPng } from '../packages/cli/dist/cli/src/receipt-png.js'

// This is an illustration, never a migration report or a signed data point.
const sample = { sessions:12, skills:4, mcp:2, memoryChars:18360, coveredLines:720 }
mkdirSync('docs', { recursive:true })
mkdirSync('output/release/0.1.0', { recursive:true })
writeFileSync('output/release/0.1.0/receipt.png', receiptPng(sample, 'preview'))
writeFileSync('docs/receipt.svg', receiptSvg(sample, 'preview') + '\n')
