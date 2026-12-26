import { useSyncExternalStore } from 'react';

/** A tiny observable value: enough state management for this app. */
export class Store<T extends object> {
  private listeners = new Set<() => void>();
  constructor(private value: T) {}
  get = () => this.value;
  set = (patch: Partial<T> | ((v: T) => Partial<T>)) => {
    const p = typeof patch === 'function' ? patch(this.value) : patch;
    if (Object.keys(p).every((k) => Object.is(this.value[k as keyof T], p[k as keyof T]))) return;
    this.value = { ...this.value, ...p };
    for (const l of [...this.listeners]) l();
  };
  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => void this.listeners.delete(l);
  };
}

export function useStore<T extends object, R>(s: Store<T>, pick: (v: T) => R): R {
  return useSyncExternalStore(s.subscribe, () => pick(s.get()));
}
