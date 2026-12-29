#!/usr/bin/env node
import { VERSION } from '../../core/src/version.js'

if (process.argv.includes('--version')) console.log(VERSION)
else console.log('ByeClaude Kit ' + VERSION + ' · development preview')
