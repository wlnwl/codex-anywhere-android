import { useCallback, useEffect, useMemo, useState } from 'react';
import type { DirectChannel } from '../../src/shared/direct-chat';
import { loadEnvironmentValue, storeEnvironmentValue } from './execution-environments';
import { t } from './i18n';

export type DirectRequest = <T>(action: string, payload: Record<string, unknown>) => Promise<T>;
const selectionKey = 'bridge.directChannel.v1';

export function directChannelSource(channel: DirectChannel) {
  return channel.nodeName || (channel.botArkNode === 'cloud' ? t('云端 BotArk', 'Cloud BotArk') : t('本机 BotArk', 'PC BotArk'));
}

export function useDirectChannels(accountId: string, online: boolean, revision: number, request: DirectRequest) {
  const [selection, setSelection] = useState<{ accountId: string; id: string }>();
  const id = useMemo(() => accountId && (selection?.accountId === accountId ? selection.id
    : loadEnvironmentValue(selectionKey, accountId) || ''), [accountId, selection]);
  const [directory, setDirectory] = useState<{ accountId: string; channels: DirectChannel[] }>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!accountId || !online) return;
    let current = true;
    setError('');
    request<{ accountId: string; channels: DirectChannel[] }>('direct.channels', {}).then(value => {
      if (current && value.accountId === accountId) setDirectory(value);
    }).catch(err => { if (current) setError(String(err instanceof Error ? err.message : err)); });
    return () => { current = false; };
  }, [accountId, online, revision, request, attempt]);
  const select = useCallback((id: string) => {
    if (!accountId) return;
    storeEnvironmentValue(selectionKey, accountId, id);
    setSelection({ accountId, id });
  }, [accountId]);
  const channels = accountId && directory?.accountId === accountId ? directory.channels : undefined;
  return { id, channels, error, select, retry: () => setAttempt(value => value + 1) };
}
