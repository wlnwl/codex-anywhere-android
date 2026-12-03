import { t } from './i18n';
import { BrandMark } from './brand-mark';

export function StartupScreen({ status }: { status: string }) {
  return (
    <main className="startup-shell" aria-busy="true" aria-live="polite">
      <div className="startup-visual" aria-hidden="true">
        <div className="startup-orbit"><i /><i /><i /></div>
        <div className="startup-mark"><BrandMark className="startup-brand-mark" size={52} /><i /></div>
      </div>
      <div className="startup-copy">
        <strong>AI ANYWHERE</strong>
        <span>{status || t('正在恢复上次会话…', 'Restoring your last session…')}</span>
        <div className="startup-pulse" aria-hidden="true"><i /><i /><i /></div>
      </div>
    </main>
  );
}
