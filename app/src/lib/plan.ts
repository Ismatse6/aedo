import { useEffect, useState } from 'react';
import { getPlan, type Plan } from './server';
import { activeServer, settings } from './settings';
import { status } from './speech';
import { useStore } from './store';
import type { How } from './types';

/** What would happen if a job was ordered now, before ordering it. */
export interface Forecast {
  plan: Plan;
  /** What to do if it does not fit in the graphics card. Undefined when it does. */
  how?: How;
  /** Seconds it would take, done in that way. */
  time: (units: number, how?: How) => number;
}

/** Without choosing, the one that bothers the least: the small model, and otherwise not taking away what others are using. */
export const usual = (p: Plan): How | undefined => (p.fits ? undefined : p.ways.some((w) => w.how === 'small') ? 'small' : p.why === 'others' ? 'wait' : 'turn');
export const wayOf = (p: Plan, how?: How) => p.ways.find((w) => w.how === how) ?? p.ways[0];

export function forecast(plan: Plan, chosen?: How): Forecast {
  const how = !plan.fits && plan.ways.some((w) => w.how === chosen) ? chosen : usual(plan);
  return { plan, how, time: (units, h = how) => plan.ahead + units / wayOf(plan, h).pace };
}

/** `query`: what it is about, as the server wants it; null, nothing to ask. Null while it is not known, and with a server that does not tell. */
export function useForecast(query: string | null, chosen?: How): Forecast | null {
  const on = useStore(status, (s) => s.state === 'online' && !!s.info?.card);
  const [got, set] = useState<{ query: string; plan: Plan } | null>(null);
  useEffect(() => {
    if (!on || !query) return;
    let gone = false;
    const ask = () => {
      const s = activeServer(settings.get());
      if (s?.kind === 'aedo' && document.visibilityState === 'visible') void getPlan(s, query).then((plan) => !gone && set({ query, plan }), () => {});
    };
    ask();
    const timer = setInterval(ask, 8000);
    return () => {
      gone = true;
      clearInterval(timer);
    };
  }, [on, query]);
  return on && got && got.query === query ? forecast(got.plan, chosen) : null;
}
