// Captured over HTTPS. The feed's creationTime describes publication, not the time we verified it.
export const BOTS_URL = 'https://claude.com/crawling/bots.json'
export const BOTS_CHECKED = '2026-12-29T06:25:44Z'
export const BOTS_PUBLISHED = '2026-12-19T23:26:35Z'
export const BOTS_PREFIXES = [
  '216.73.216.0/22',
  '34.162.230.222/32',
  '34.162.244.71/32',
  '34.162.191.81/32',
  '34.162.86.102/32',
  '136.79.143.251/32',
  '136.83.20.215/32',
  '34.162.111.78/32',
  '34.162.90.102/32',
  '34.162.27.34/32',
  '34.152.124.140/32',
  '34.153.21.190/32',
  '34.186.252.4/32',
  '34.162.153.71/32',
  '153.61.208.192/27',
] as const

export interface EdgeOptions {
  /** Only ClaudeBot is denied by default. */
  blockSearch?: boolean
  blockUser?: boolean
}

export function agents(options: EdgeOptions) {
  return ['ClaudeBot', ...(options.blockSearch ? ['Claude-SearchBot'] : []), ...(options.blockUser ? ['Claude-User'] : [])]
}
