import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useT } from '../lib/i18n';
import { toasts } from '../lib/library';
import { useStore } from '../lib/store';
import { Icon } from './icons';

export function Sheet({ title, onClose, wide, calm, must, children }: { title: string; onClose: () => void; wide?: boolean; /** It needs an answer: it cannot be closed without one. */ must?: boolean; /** Leaves its fields alone when it opens, so that a phone does not bring out the keyboard. */ calm?: boolean; children: ReactNode }) {
  const t = useT();
  const ref = useRef<HTMLDialogElement>(null);
  const down = useRef<EventTarget | null>(null);
  useEffect(() => {
    const d = ref.current!;
    if (!d.open) d.showModal();
    // Otherwise the close button would take the focus, with a ring around it.
    ((!calm && d.querySelector<HTMLElement>('input.field, textarea.field')) || d).focus();
    return () => d.close();
  }, []);
  return (
    <dialog
      ref={ref}
      tabIndex={-1}
      className={wide ? 'wide' : undefined}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      // The second Escape closes a dialog whatever the page says.
      onClose={() => must && ref.current?.isConnected && !ref.current.open && ref.current.showModal()}
      onPointerDown={(e) => (down.current = e.target)}
      onClick={(e) => e.target === ref.current && down.current === ref.current && onClose()}
    >
      <header>
        <h2 className="title">{title}</h2>
        {!must && <IconButton icon="close" label={t('close')} onClick={onClose} />}
      </header>
      <div className="body">{children}</div>
    </dialog>
  );
}

export function IconButton({ icon, label, size, ...p }: { icon: string; label: string; size?: number } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" aria-label={label} title={label} {...p} className={`ib ${p.className ?? ''}`}>
      <Icon name={icon} size={size} />
    </button>
  );
}

export interface MenuItem {
  label: string;
  icon?: string;
  danger?: boolean;
  checked?: boolean;
  run: () => void;
}

/** A button with its menu. It opens upwards or to the side when there is no room, and always fits whole. */
export function MenuButton({ items, label, className, children, onOpen }: { items: MenuItem[]; label: string; className?: string; children: ReactNode; onOpen?: () => void }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<React.CSSProperties>({ visibility: 'hidden' });

  useLayoutEffect(() => {
    if (!open || !menu.current || !wrap.current) return;
    const b = wrap.current.getBoundingClientRect();
    // Its rectangle would be measured mid-animation, a little smaller than it ends up.
    const m = { width: menu.current.offsetWidth, height: menu.current.offsetHeight };
    const area = wrap.current.closest('.scroll')?.getBoundingClientRect() ?? { top: 0, bottom: innerHeight, left: 0, right: innerWidth };
    const [from, to] = [Math.max(0, area.top) + 8, Math.min(innerHeight, area.bottom) - 8];
    const height = Math.min(m.height, to - from);
    const wanted = b.bottom + 6 + height > to && b.top - 6 - height >= from ? b.top - 6 - height : b.bottom + 6;
    setPos({
      top: Math.max(from, Math.min(wanted, to - height)) - b.top,
      left: Math.max(area.left + 12, Math.min(b.right - m.width, area.right - m.width - 12)) - b.left,
      ...(height < m.height && { maxHeight: height, overflowY: 'auto' }),
    });
    menu.current.querySelector<HTMLButtonElement>('[aria-checked="true"], button')?.focus({ preventScroll: true });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => !wrap.current?.contains(e.target as Node) && setOpen(false);
    addEventListener('pointerdown', away);
    return () => removeEventListener('pointerdown', away);
  }, [open]);

  const key = (e: React.KeyboardEvent) => {
    if (!open) return;
    const all = Array.from(menu.current?.querySelectorAll('button') ?? []);
    const i = all.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'Escape') {
      setOpen(false);
      wrap.current?.querySelector('button')?.focus();
    } else if (e.key === 'ArrowDown') all[(i + 1) % all.length]?.focus();
    else if (e.key === 'ArrowUp') all[(i - 1 + all.length) % all.length]?.focus();
    else if (e.key === 'Tab') return setOpen(false);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <span ref={wrap} style={{ position: 'relative', display: 'inline-flex' }} onKeyDown={key}>
      <button
        type="button"
        className={className ?? 'ib'}
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          if (!open) onOpen?.();
          setPos({ visibility: 'hidden' });
          setOpen(!open);
        }}
      >
        {children}
      </button>
      {open && (
        <div className="menu" role="menu" ref={menu} style={pos}>
          {items.map((i) => (
            <button
              key={i.label}
              role={i.checked === undefined ? 'menuitem' : 'menuitemradio'}
              aria-checked={i.checked}
              className={i.danger ? 'danger' : undefined}
              onClick={() => {
                setOpen(false);
                i.run();
              }}
            >
              {i.icon && <Icon name={i.icon} size={19} />}
              {i.label}
              {i.checked && <Icon name="check" size={18} className="end" />}
            </button>
          ))}
        </div>
      )}
    </span>
  );
}

export interface GoingProps { text: string; /** From 0 to 1. Undefined while it is not known. */ share?: number; bad?: boolean; /** It waits for the graphics card: something else could be chosen. */ stuck?: boolean }

/** How a long job is going. */
export function Going({ text, share, bad }: GoingProps) {
  return (
    <div className="going" role="status">
      <div className={share === undefined && !bad ? 'meter idle' : 'meter'}><i style={share === undefined ? undefined : { width: `${Math.max(2, share * 100)}%` }} /></div>
      <p className={bad ? 'err' : 'hint'}>{text}</p>
    </div>
  );
}

export function Segmented<V extends string>({ value, options, onChange, label }: { value: V; options: { value: V; label: string }[]; onChange: (v: V) => void; label: string }) {
  return (
    <div className="seg" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={o.value === value} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Switch({ checked, onChange, label, hint }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint?: string }) {
  return (
    <button type="button" className="switch" role="switch" aria-checked={checked} onClick={() => onChange(!checked)}>
      <span>
        {label}
        {hint && <small>{hint}</small>}
      </span>
      <i />
    </button>
  );
}

export function Slider({ value, min, max, step, onChange, label, text }: { value: number; min: number; max: number; step: number; onChange: (v: number) => void; label: string; text?: string }) {
  return (
    <input
      type="range"
      aria-label={label}
      aria-valuetext={text}
      min={min}
      max={max}
      step={step}
      value={value}
      style={{ '--f': `${((value - min) / (max - min)) * 100}%` } as React.CSSProperties}
      onChange={(e) => onChange(Number(e.target.value))}
    />
  );
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // The clipboard API is missing on plain http pages.
    const a = document.createElement('textarea');
    a.value = text;
    a.style.position = 'fixed';
    a.style.opacity = '0';
    (document.querySelector('dialog[open]') ?? document.body).append(a);
    a.select();
    const ok = document.execCommand('copy');
    a.remove();
    return ok;
  }
}

export function Command({ code }: { code: string }) {
  const t = useT();
  const [ok, setOk] = useState(false);
  return (
    <div className="cmd">
      <code tabIndex={0}>{code}</code>
      <IconButton
        icon={ok ? 'check' : 'copy'}
        label={t(ok ? 'copied' : 'copy')}
        onClick={async () => {
          if (await copyText(code)) {
            setOk(true);
            setTimeout(() => setOk(false), 1800);
          }
        }}
      />
    </div>
  );
}

export function Toasts() {
  const list = useStore(toasts, (s) => s.list);
  return (
    <div className="toasts" role="status" aria-live="polite">
      {list.map((x) => (
        <div key={x.id} className={`toast ${x.tone}`}>
          <span>{x.text}</span>
          {x.action && (
            <button
              onClick={() => {
                x.action!.run();
                toasts.set((s) => ({ list: s.list.filter((y) => y.id !== x.id) }));
              }}
            >
              {x.action.label}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
