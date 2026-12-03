export type NativePlatform = 'dot' | 'meta-muse' | 'cue'
export type NativeAccountStatus = 'online' | 'busy' | 'attention' | 'offline' | 'error'

export interface NativeBotAccount {
  botId: string
  accountId: string
  platform: NativePlatform
  name: string
  accountName: string
  status: NativeAccountStatus
  sessionId?: string
  cueAgentId?: string
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function field(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 512 && value.trim().length > 0
}

function accountStatus(value: unknown): value is NativeAccountStatus {
  return value === 'online' || value === 'busy' || value === 'attention' || value === 'offline' || value === 'error'
}

/** Project the cloud BotArk window's current account selection. Omit messages and account internals. */
export function projectNativeAccounts(bots: unknown, accounts: unknown): NativeBotAccount[] {
  if (!Array.isArray(bots) || !record(accounts)) return []
  const rows = []
  for (const bot of bots) {
    if (!record(bot) || !field(bot.activeAccountId) || !Object.hasOwn(accounts, bot.activeAccountId)) continue
    const account = accounts[bot.activeAccountId]
    if (!record(account) || account.id !== bot.activeAccountId || account.platformId !== bot.platformId) continue
    rows.push({
      botId: bot.id,
      accountId: account.id,
      platform: bot.platformId,
      name: bot.name,
      accountName: field(account.label) ? account.label : account.displayName,
      status: account.status,
      sessionId: bot.activeSessionId,
      cueAgentId: bot.selectedAgentId
    })
  }
  return parseNativeAccounts(rows)
}

/** Validate the catalog received through the trusted cloud window's dedicated IPC channel. */
export function parseNativeAccounts(value: unknown): NativeBotAccount[] {
  if (!Array.isArray(value)) return []
  const result: NativeBotAccount[] = []
  for (const row of value) {
    if (!record(row)) continue
    const { botId, accountId, platform, name, accountName, status, sessionId, cueAgentId } = row
    if (platform !== 'dot' && platform !== 'meta-muse' && platform !== 'cue') continue
    if (!field(botId) || !field(accountId) || !accountStatus(status)) continue
    if (sessionId != null && sessionId !== '' && !field(sessionId)) continue
    if (platform === 'cue' && (!field(cueAgentId) || cueAgentId.startsWith('cue_default_'))) continue
    const title = field(name) ? name : { dot: 'Dot', 'meta-muse': 'Muse', cue: 'Cue' }[platform]
    result.push({
      botId, accountId, platform, status, name: title,
      accountName: field(accountName) ? accountName : title,
      ...(field(sessionId) ? { sessionId } : {}),
      ...(platform === 'cue' && field(cueAgentId) ? { cueAgentId } : {})
    })
  }
  return result
}
