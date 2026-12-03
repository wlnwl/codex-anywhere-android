import { memo, useMemo } from 'react';
import {
  formatDate,
  isSessionRunning,
  sessionProjectName,
  sessionUpdatedAt,
  type SessionAttentionState,
} from './app-utils';
import type { ExecutionState, Session } from './app-types';
import { t } from './i18n';
import { SidebarIcon } from './ui-components';
import { EnvironmentSwitcher } from './environment-switcher';
import type { EnvironmentLabels } from './execution-environments';
import type { DirectChannel } from '../../src/shared/direct-chat';

type SessionSidebarProps = {
  open: boolean;
  environmentId: string;
  environmentIds: string[];
  environmentLabels?: EnvironmentLabels;
  onEnvironmentRename?: (id: string, label: string) => Promise<void>;
  onlineEnvironmentIds: string[];
  sessions: Session[];
  selectedThreadId: string | null;
  executionState: ExecutionState;
  attention: SessionAttentionState;
  searchOpen: boolean;
  search: string;
  onSearchOpenChange: (open: boolean) => void;
  onSearchChange: (search: string) => void;
  onEnvironmentChange: (environmentId: string) => void;
  directChannels?: DirectChannel[];
  directChannelId?: string;
  onDirectChange?: (id: string) => void;
  onNewSession: () => void;
  supportsCollaboration?: boolean;
  onOpenTeam?: () => void;
  onClose: () => void;
  onSelect: (session: Session) => void;
};

/**
 * Kept outside App so prompt typing and live progress updates do not rebuild a
 * potentially long session list. It still refreshes for real session/status changes.
 */
export const SessionSidebar = memo(function SessionSidebar({
  open,
  environmentId,
  environmentIds,
  environmentLabels,
  onEnvironmentRename,
  onlineEnvironmentIds,
  sessions,
  selectedThreadId,
  executionState,
  attention,
  searchOpen,
  search,
  onSearchOpenChange,
  onSearchChange,
  onEnvironmentChange,
  directChannels,
  directChannelId,
  onDirectChange,
  onNewSession,
  supportsCollaboration,
  onOpenTeam,
  onClose,
  onSelect,
}: SessionSidebarProps) {
  const visibleSessions = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    const matches = query
      ? sessions.filter((session) => `${session.title} ${session.cwd || ''} ${session.preview || ''}`
        .toLocaleLowerCase().includes(query))
      : sessions;
    return [...matches]
      .sort((left, right) => sessionUpdatedAt(right.updatedAt) - sessionUpdatedAt(left.updatedAt));
  }, [search, sessions]);

  return (
    <aside className={`sidebar ${open ? 'open' : ''}`} aria-label={t('会话列表', 'Session list')}>
      <div className="sidebar-head">
        <div><p className="eyebrow">AI ANYWHERE</p></div>
        <div className="sidebar-actions">
          {!directChannelId && <><button className="sidebar-tool" onClick={onNewSession} aria-label={t('新会话', 'New session')} title={t('新会话', 'New session')}>
            <SidebarIcon name="plus" />
          </button>
          <button
            className={`sidebar-tool ${searchOpen ? 'active' : ''}`}
            onClick={() => {
              if (searchOpen) onSearchChange('');
              onSearchOpenChange(!searchOpen);
            }}
            aria-label={searchOpen ? t('收起搜索', 'Collapse search') : t('搜索会话', 'Search sessions')}
            title={searchOpen ? t('收起搜索', 'Collapse search') : t('搜索会话', 'Search sessions')}
          >
            <SidebarIcon name="search" />
          </button></>}
          <button className="sidebar-tool mobile-only" onClick={onClose} aria-label={t('收起会话列表', 'Collapse session list')} title={t('收起会话列表', 'Collapse session list')}>
            <SidebarIcon name="panel-close" />
          </button>
        </div>
      </div>
      {onOpenTeam && <button type="button" className="sidebar-collab" aria-haspopup="dialog" onClick={onOpenTeam}>
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
          <circle cx="12" cy="8" r="3.5" /><path d="M4.5 21v-2.5a7.5 7.5 0 0 1 15 0V21" />
        </svg>
        {t('团队账号与设备', 'Team account and devices')}
      </button>}
      {supportsCollaboration && <a className="sidebar-collab" href="/workspace" target="_blank" rel="noopener">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
          <rect x="3" y="3" width="7" height="7" rx="2" /><rect x="14" y="14" width="7" height="7" rx="2" /><path d="M7 10v6a2 2 0 0 0 2 2h5M10 6h6a2 2 0 0 1 2 2v6" />
        </svg>
        {t('协作工作台', 'Team workspace')}
      </a>}
      <EnvironmentSwitcher value={environmentId} environmentIds={environmentIds}
        labels={environmentLabels} onRename={onEnvironmentRename}
        directChannels={directChannels} directChannelId={directChannelId} onDirectChange={onDirectChange}
        onlineEnvironmentIds={onlineEnvironmentIds} onChange={onEnvironmentChange} />
      {supportsCollaboration && <a className="sidebar-connect-agent" href="/workspace?view=local" target="_blank" rel="noopener">
        <SidebarIcon name="plus" />{t('连接其他 Agent', 'Connect another agent')}
      </a>}
      {!directChannelId && searchOpen && (
        <label className="compact-search session-search-panel">
          <span className="compact-search-icon"><SidebarIcon name="search" /></span>
          <input
            autoFocus
            value={search}
            onChange={(event) => onSearchChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                onSearchChange('');
                onSearchOpenChange(false);
              }
            }}
            placeholder={t('搜索会话或目录', 'Search sessions or folders')}
          />
        </label>
      )}
      {!directChannelId && <nav className="session-list">
        {visibleSessions.map((session) => {
          const sessionRunning = isSessionRunning(session.status)
            || attention[session.id] === 'running'
            || (session.id === selectedThreadId
              && (executionState === 'running' || executionState === 'waiting'));
          const completedUnread = !sessionRunning && attention[session.id] === 'unread';
          const projectName = sessionProjectName(session.cwd);
          return (
            <button
              key={session.id}
              className={`session-card ${selectedThreadId === session.id ? 'active' : ''} ${sessionRunning ? 'running' : ''} ${completedUnread ? 'completed-unread' : ''}`}
              onClick={() => onSelect(session)}
            >
              <span className="session-title" title={session.title || session.id}>{session.title || session.id}</span>
              <span className="session-meta">
                {sessionRunning && <span className="session-running-dot" aria-label={t('运行中', 'Running')} title={t('运行中', 'Running')} />}
                {completedUnread && <span className="session-unread-dot" aria-label={t('已完成，未读', 'Completed, unread')} title={t('已完成，未读', 'Completed, unread')} />}
                <span
                  className={projectName ? 'session-project' : 'session-project placeholder'}
                  title={projectName ? session.cwd : undefined}
                >
                  {projectName || 'General session'}
                </span>
                <time>{formatDate(session.updatedAt)}</time>
              </span>
            </button>
          );
        })}
        {!visibleSessions.length && <p className="empty-list">{t('没有匹配的会话', 'No matching sessions')}</p>}
      </nav>}
    </aside>
  );
});
