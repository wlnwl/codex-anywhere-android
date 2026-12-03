import { ipcMain, type BrowserWindow, type IpcMainEvent } from 'electron'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { timingSafeEqual } from 'node:crypto'
import { runDotRpc } from '../dot/dotIpc'
import { isDotAckMessage } from '../dot/dotNormalizers'
import { runCueRpc } from '../cue/cueIpc'
import { cancelCueNativeTurn } from '../cue/cueChatSocket'
import { parseNativeAccounts, type NativeBotAccount } from './accounts'
import { runNativeCue } from './cue'
import { runNativeDot } from './dot'
import { sendNativeMuse, type NativeMuseManager } from './muse'

const accountsChannel = 'aianywhere:native-accounts'
const maxBodyBytes = 1024 * 1024
const turnTimeout = 8 * 60 * 1000

function respond(res: ServerResponse, status: number, data: unknown) {
  if (res.destroyed || res.writableEnded) return
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(data))
}

async function readTurn(request: IncomingMessage) {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > maxBodyBytes) throw new Error('botark_native_body_too_large')
    chunks.push(chunk)
  }
  const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if (!body || typeof body.botId !== 'string' || typeof body.accountId !== 'string' ||
      !['dot', 'meta-muse', 'cue'].includes(body.platform) || typeof body.text !== 'string' || !body.text.trim() ||
      typeof body.requestId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(body.requestId)) {
    throw new Error('botark_native_invalid_turn')
  }
  return body as { botId: string; accountId: string; platform: NativeBotAccount['platform']; text: string; requestId: string }
}

export function installNativeHost(win: BrowserWindow, manager: NativeMuseManager) {
  let tokenFile = process.env.BOTARK_NATIVE_TOKEN_FILE
  if (!tokenFile && process.platform === 'win32' && process.env.LOCALAPPDATA) {
    const path = join(process.env.LOCALAPPDATA, 'AIAnywhere', 'BotArkNative', 'host.token')
    if (existsSync(path)) tokenFile = path
  }
  if (!tokenFile) return
  const token = readFileSync(tokenFile, 'utf8').trim()
  if (Buffer.byteLength(token) < 32) throw new Error('Invalid BotArk native token file')
  const credential = Buffer.from('Bearer ' + token)
  const contents = win.webContents
  let accounts: NativeBotAccount[] | undefined
  const active = new Map<string, AbortController>()
  const clear = () => {
    accounts = undefined
    for (const controller of active.values()) controller.abort()
  }
  const publish = (event: IpcMainEvent, rows: unknown) => {
    if (event.sender !== contents || !event.senderFrame || event.senderFrame !== contents.mainFrame ||
        !event.senderFrame.url.startsWith('file:')) return
    accounts = parseNativeAccounts(rows)
  }
  ipcMain.on(accountsChannel, publish)
  contents.on('did-start-loading', () => { if (contents.isLoadingMainFrame()) clear() })
  contents.on('render-process-gone', clear)

  const server = createServer(async (req, res) => {
    const fail = (status: number, error: string) => respond(res, status, { error })
    const supplied = Buffer.from(req.headers.authorization ?? '')
    if (req.headers.origin || supplied.length !== credential.length || !timingSafeEqual(supplied, credential)) {
      return fail(401, 'botark_native_unauthorized')
    }
    if (req.method === 'GET' && req.url === '/v1/assistants') {
      const bots = (accounts ?? []).map(({ cueAgentId: _cueAgentId, ...publicRow }) => publicRow)
      return respond(res, 200, { ready: accounts !== undefined, bots })
    }
    if (req.method !== 'POST' || req.url !== '/v1/turns') return fail(404, 'botark_native_not_found')
    if (!req.headers['content-type']?.startsWith('application/json')) return fail(415, 'botark_native_invalid_turn')
    let turn: Awaited<ReturnType<typeof readTurn>>
    try { turn = await readTurn(req) }
    catch (err) {
      if (err instanceof Error && err.message === 'botark_native_body_too_large') return fail(413, err.message)
      return fail(400, 'botark_native_invalid_turn')
    }
    if (!accounts) return fail(503, 'botark_native_not_ready')
    const bot = accounts.find(row => row.botId === turn.botId && row.accountId === turn.accountId && row.platform === turn.platform)
    if (!bot) return fail(409, 'botark_native_account_changed')
    if (bot.status === 'busy' || active.has(bot.accountId)) return fail(409, 'botark_native_busy')
    if (bot.status !== 'online') return fail(409, 'botark_native_login_required')
    const controller = new AbortController()
    active.set(bot.accountId, controller)
    const abort = () => controller.abort()
    res.once('close', abort)
    const timer = setTimeout(abort, turnTimeout)
    try {
      const selected = { ...turn, sessionId: bot.sessionId, signal: controller.signal }
      let text: string
      if (bot.platform === 'cue') {
        text = await runNativeCue(runCueRpc, cancelCueNativeTurn, { ...selected, cueAgentId: bot.cueAgentId },
          session => !!accounts?.some(row => row.platform === 'cue' && row.botId === bot.botId &&
            row.accountId === bot.accountId && row.cueAgentId === bot.cueAgentId &&
            (!row.sessionId || row.sessionId === session) && (row.status === 'online' || row.status === 'busy')))
      } else if (bot.platform === 'dot') {
        text = await runNativeDot(runDotRpc, isDotAckMessage, selected)
      } else {
        text = await sendNativeMuse(manager, { ...selected, conversationId: bot.botId })
      }
      respond(res, 200, { text })
    } catch (err) {
      if (controller.signal.aborted) return fail(504, 'botark_native_turn_aborted')
      if (err instanceof Error && err.message === 'dot_login_required') return fail(409, 'botark_native_login_required')
      if (err instanceof Error && err.message === 'dot_room_changed') return fail(409, 'botark_native_account_changed')
      if (err instanceof Error && (err.message === 'botark_native_login_required' || err.message === 'botark_native_account_changed')) {
        return fail(409, err.message)
      }
      if (err instanceof Error && err.message === 'botark_native_turn_aborted') return fail(504, err.message)
      fail(502, 'botark_native_turn_failed')
    } finally {
      res.off('close', abort)
      clearTimeout(timer)
      active.delete(bot.accountId)
    }
  })
  server.listen(19473, '127.0.0.1')
  win.once('closed', () => {
    ipcMain.off(accountsChannel, publish)
    clear()
    server.close()
    server.closeAllConnections()
  })
}
