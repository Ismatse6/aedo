import { Component, type ReactNode } from 'react';
import { t } from '../lib/i18n';
import { Lyre } from './icons';

/** If a screen breaks, says so and offers a way back instead of leaving everything blank. */
export class Guard extends Component<{ children: ReactNode }, { broken: boolean }> {
  state = { broken: false };
  static getDerivedStateFromError() {
    return { broken: true };
  }
  render() {
    if (!this.state.broken) return this.props.children;
    return (
      <div className="page empty" role="alert">
        <Lyre size={56} />
        <h1 className="title">{t('crash')}</h1>
        <p>{t('crashBody')}</p>
        <button className="btn main" onClick={() => { location.hash = '#/'; location.reload(); }}>{t('crashBack')}</button>
      </div>
    );
  }
}
