import { createInterface } from 'node:readline'
import { audit, planShield, shield } from '../../shield/src/index.js'
import { migrate, prepareMigration, type Homes } from '../../core/src/index.js'
import { migration, UsageError } from './options.js'
import { differences, failure, printAudit, printMigration, printShield, type Write } from './present.js'
import { makeTicket } from './ticket.js'

/** Only present a receipt for changes this interactive run actually committed. */
export async function wizard(h: Homes, write: Write, input: NodeJS.ReadableStream, env: NodeJS.ProcessEnv) {
  const rl = createInterface({ input, crlfDelay: Infinity, terminal: false })
  const lines = rl[Symbol.asyncIterator]()
  const ask = async (question: string) => {
    write(question)
    const next = await lines.next()
    if (next.done) throw new UsageError('Input ended. Already committed changes can be inspected with revert --list.')
    return next.value.trim()
  }
  const yes = async (question: string) => (await ask(question + '   [type yes / default no]')).toLowerCase() === 'yes'
  let id: string | undefined
  let shieldId: string | undefined
  let status = 0
  try {
    write('BYECLAUDE KIT    /    Local only · No anonymous reports from this guide')
    write('\n01    MIGRATE    搬家与续聊')
    const mode = await ask('Choose 1 sessions + assets, 2 assets only, 3 exported chat archive, S skip   [1]')
    if (mode.toLowerCase() !== 's') {
      if (!['', '1', '2', '3'].includes(mode)) throw new UsageError('Select 1, 2, 3 or S.')
      const archive = mode === '3' ? await ask('Path to an exported ZIP, conversations.json or memory file') : ''
      if (mode === '3' && !archive) throw new UsageError('Choose an export file.')
      const to = archive ? 'codex' : (await ask('Targets separated by commas   [codex]   gemini, cursor, opencode')) || 'codex'
      const opts = migration(h, { to, archive: archive ? [archive] : undefined, 'assets-only': mode === '2' })
      try {
        const plan = prepareMigration(opts)
        const preview = await migrate(opts, plan)
        printMigration(write, differences(h, preview), false)
        if (preview.changed && await yes('Apply this plan, including any global files shown above?')) {
          const applied = await migrate({ ...opts, dryRun: false }, plan)
          id = applied.id ?? undefined
          printMigration(write, differences(h, applied), false)
        }
      } catch (error) {
        if (error instanceof UsageError) throw error
        status = 1
        write('MIGRATE    ' + failure(error).error)
        write('Inspect pending snapshots with revert --list before retrying. Continuing with read-only checks.')
      }
    }
    write('\n02    AUDIT    离线体检')
    printAudit(write, audit({ homes: h, env }))
    write('\n03    SHIELD    可选许可迁移')
    if (!status && await yes('Preview MITNC-1.1? It restricts use and can affect distribution.')) {
      const scope = await ask('Independently owned subdirectory   [.]')
      const holder = await ask('Authorized copyright holder')
      if (!holder) throw new UsageError('Supply the authorized holder.')
      const options = { homes: h, scope: scope || '.', holder, confirmRights: true, dryRun: true }
      const plan = planShield(options)
      const preview = await shield(options, plan)
      printShield(write, differences(h, preview))
      if (preview.blockers.length) {
        status = 1
        write('Blocked. Leave third-party code unchanged. Review the licensing and ownership evidence first.')
      } else if (preview.changed && await yes('Do you hold all required rights and authorize applying this precise license plan?')) {
        const applied = await shield({ ...options, dryRun: false }, plan)
        shieldId = applied.id ?? undefined
        printShield(write, differences(h, applied))
      }
    }
    write('\n04    BREAKUP RECEIPT    分手交割单')
    if (id || shieldId) {
      const receipt = await makeTicket(h, { id, 'shield-id': shieldId })
      if ('text' in receipt && receipt.text) write(receipt.text)
      const folder = await ask('Directory to save SVG, PNG and share text   [Enter to skip]')
      if (folder) {
        const result = await makeTicket(h, { id, 'shield-id': shieldId, out: folder })
        if ('files' in result && result.files) write('Saved locally    ' + result.files.join(' · '))
      }
    } else write('No new committed changes. No receipt generated.')
    return status
  } finally { rl.close() }
}
