#!/usr/bin/env node
import { runCli } from './run.js'

process.exitCode = await runCli(process.argv.slice(2), {
  input: process.stdin,
  tty: !!(process.stdin.isTTY && process.stdout.isTTY),
  write: line => process.stdout.write(line + '\n'),
  error: line => process.stderr.write(line + '\n'),
})
