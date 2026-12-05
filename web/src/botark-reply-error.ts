import { t } from './i18n';

export function botArkReplyError(code: string, runtime?: string): string | undefined {
  const legacyTimeout = code === 'The operation was aborted due to timeout';
  if (code === 'botark_dot_reply_timeout' || (legacyTimeout && runtime === 'botark-dot')) {
    return t('等待 Dot 回复超时，消息可能已送达。重发前请先在 BotArk 中核对这次会话。',
      'Timed out waiting for Dot’s reply. Your message may have arrived. Check the conversation in BotArk before sending it again.');
  }
  if (code === 'botark_native_turn_aborted' || code === 'This operation was aborted') {
    return t('等待助手回复已中止（服务重启、连接中断或已取消），消息可能已送达。重发前请先在 BotArk 中核对这次会话。',
      'Stopped waiting for the assistant’s reply (service restarted, connection dropped, or cancelled). Your message may have arrived. Check the conversation in BotArk before sending it again.');
  }
  if (code === 'botark_reply_timeout' || legacyTimeout) {
    return t('等待助手回复超时，消息可能已送达。重发前请先核对这次会话。',
      'Timed out waiting for the assistant’s reply. Your message may have arrived. Check the conversation before sending it again.');
  }
}
