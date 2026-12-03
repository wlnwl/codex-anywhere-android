import { useBotStore } from './store/botStore'
import { projectNativeAccounts } from '../../main/anywhere-native/accounts'

declare global {
  interface Window { anywhereNative?: { publishAccounts(rows: unknown): void } }
}

let previous: string | undefined
const publish = (state: ReturnType<typeof useBotStore.getState>) => {
  if (!window.anywhereNative) return
  const rows = projectNativeAccounts(state.bots, state.accounts)
  const serialized = JSON.stringify(rows)
  if (serialized === previous) return
  window.anywhereNative.publishAccounts(rows)
  previous = serialized
}
useBotStore.subscribe((state, old) => {
  if (state.bots !== old.bots || state.accounts !== old.accounts) publish(state)
})
publish(useBotStore.getState())
