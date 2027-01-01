import type { ReactNode, SVGProps } from 'react';

const P: Record<string, ReactNode> = {
  library: <path d="M5 4v16M10 4v16M14.5 5l4.5 14.500" />,
  voice: <path d="M4 10v4M8 7v10M12 4v16M16 8v8M20 10.500v3" />,
  settings: <><path d="M4 7h9M17 7h3M4 17h3M11 17h9" /><circle cx="15" cy="7" r="2.200" /><circle cx="9" cy="17" r="2.200" /></>,
  plus: <path d="M12 5v14M5 12h14" />,
  translate: <><path d="M4 6h10M9 4v2M12 6c-1 4.500-4 7.500-8 9M6.500 9.500c1.500 3 4 5 6.500 6" /><path d="m12.500 20 4-10 4 10M14 16.500h5" /></>,
  search: <><circle cx="11" cy="11" r="6.500" /><path d="m16 16 4.500 4.500" /></>,
  more: <><circle cx="5" cy="12" r="1" fill="currentColor" /><circle cx="12" cy="12" r="1" fill="currentColor" /><circle cx="19" cy="12" r="1" fill="currentColor" /></>,
  close: <path d="m6 6 12 12M18 6 6 18" />,
  back: <path d="M19 12H5M11 6l-6 6 6 6" />,
  left: <path d="m14 6-6 6 6 6" />,
  right: <path d="m10 6 6 6-6 6" />,
  up: <path d="m6 15 6-6 6 6" />,
  down: <path d="m6 9 6 6 6-6" />,
  note: <><path d="M4.500 4.500h15v10l-5 5h-10z" /><path d="M19.500 14.500h-5v5M8.500 9h7M8.500 12.500h4" /></>,
  mark: <path d="M7 4h10v16l-5-4-5 4z" />,
  markOn: <path d="M7 4h10v16l-5-4-5 4z" fill="currentColor" />,
  toc: <path d="M4 6h16M4 12h11M4 18h14" />,
  type: <path d="M3 18 8 6l5 12M4.800 14h6.400M15 18l3-7.500 3 7.500M16.200 15.500h3.600" />,
  page: <><path d="M6 3h8l4 4v14H6z" /><path d="M14 3v4h4" /></>,
  text: <path d="M5 6h14M5 10h14M5 14h14M5 18h8" />,
  file: <><path d="M6 3h8l4 4v14H6z" /><path d="M14 3v4h4M12 11v6M9 14h6" /></>,
  paste: <><rect x="6" y="5" width="12" height="16" rx="2" /><path d="M9 5V3h6v2M9.500 11h5M9.500 15h5" /></>,
  star: <path d="m12 3.800 2.500 5.200 5.700.8-4.100 4 1 5.700-5.100-2.700-5.100 2.700 1-5.700-4.100-4 5.700-.8z" />,
  starOn: <path d="m12 3.800 2.500 5.200 5.700.8-4.100 4 1 5.700-5.100-2.700-5.100 2.700 1-5.700-4.100-4 5.700-.8z" fill="currentColor" />,
  view: <><rect x="4" y="4" width="6.500" height="9" rx="1.200" /><rect x="13.500" y="4" width="6.500" height="9" rx="1.200" /><path d="M4 17h6.500M13.500 17h6.500M4 20h4M13.500 20h4" /></>,
  keyboard: <><rect x="3" y="6" width="18" height="12" rx="2" /><path d="M7 10h.01M11 10h.01M15 10h.01M8 14h8" /></>,
  filter: <path d="M4 6h16M7 12h10M10.500 18h3" />,
  info: <><circle cx="12" cy="12" r="8.500" /><path d="M12 11v5M12 7.800h.01" /></>,
  folder: <path d="M3.500 6.500a1 1 0 0 1 1-1h5l2 2.500h8a1 1 0 0 1 1 1v9.500a1 1 0 0 1-1 1h-15a1 1 0 0 1-1-1z" />,
  camera: <><path d="M4 8h3l1.500-3h7L17 8h3v11H4z" /><circle cx="12" cy="13" r="3.500" /></>,
  link: <path d="M10 14a4 4 0 0 0 5.700 0l3-3A4 4 0 0 0 13 5.300l-1 1M14 10a4 4 0 0 0-5.700 0l-3 3a4 4 0 0 0 5.700 5.700l1-1" />,
  prev: <path d="M18 6 9 12l9 6zM6 6v12" fill="currentColor" />,
  next: <path d="m6 6 9 6-9 6zM18 6v12" fill="currentColor" />,
  back2: <path d="m12 6-7 6 7 6zM20 6l-7 6 7 6z" fill="currentColor" />,
  fwd2: <path d="m12 6 7 6-7 6zM4 6l7 6-7 6z" fill="currentColor" />,
  play: <path d="M8 5.200 19 12 8 18.800z" fill="currentColor" />,
  pause: <path d="M8.500 5.500v13M15.500 5.500v13" strokeWidth="3.600" />,
  moon: <path d="M19.500 14.500A8 8 0 0 1 9.500 4.500a8 8 0 1 0 10 10z" />,
  check: <path d="m5 12.500 4.500 4.500L19 7.500" />,
  trash: <path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13" />,
  pencil: <path d="M4 20l1-4L16 5l3 3L8 19zM14 7l3 3" />,
  download: <path d="M12 4v11M7 11l5 5 5-5M5 20h14" />,
  upload: <path d="M12 15V4M7 9l5-5 5 5M5 20h14" />,
  music: <><circle cx="7.500" cy="17.500" r="2.500" /><circle cx="17" cy="15.500" r="2.500" /><path d="M10 17.500V6l9.500-2v11.500" /></>,
  copy: <><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V5a1 1 0 0 1 1-1h9" /></>,
  scan: <path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M8 12h8" />,
  /** A graphics card, with its fan. */
  chip: <><path d="M3 5v15M3 7h17a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H3M7 17v2.500h6V17" /><circle cx="14.500" cy="12" r="2.700" /><path d="M7 10.500v3" /></>,
  server: <><rect x="4" y="4" width="16" height="7" rx="1.500" /><rect x="4" y="13" width="16" height="7" rx="1.500" /><path d="M8 7.500h.01M8 16.500h.01" strokeWidth="2.400" /></>,
  /** Two masks, one in front of the other. */
  cast: <><path d="M3 5.500c3 1.200 6.500 1.200 9.500 0v5.200c0 3.300-2.100 5.600-4.750 6.800C5.100 16.300 3 14 3 10.700Z" /><path d="M6 9.500h.010M9.500 9.500h.010M6 12.800c1.100.9 2.400.9 3.500 0" /><path d="M15.500 8.200c1.900.200 3.700 0 5.500-.700v5.200c0 3.300-2.100 5.600-4.750 6.800-1.500-.700-2.800-1.700-3.700-3" /><path d="M18 11.700h.010M15.300 15.900c.9-.700 2-.800 3-.200" /></>,
  family: <><circle cx="8.500" cy="8.500" r="3" /><path d="M3 19c0-3.500 2.400-5.500 5.500-5.500S14 15.500 14 19" /><circle cx="16.500" cy="9.500" r="2.300" /><path d="M16.500 14c2.600 0 4.500 1.700 4.500 4.500" /></>,
  eyeOff: <><path d="M4 12s3-5.500 8-5.500S20 12 20 12s-3 5.500-8 5.500S4 12 4 12zM5 19 19 5" /></>,
  lock: <><rect x="5.500" y="10.500" width="13" height="9.500" rx="1.500" /><path d="M8.500 10.500V8a3.500 3.500 0 0 1 7 0v2.500" /></>,
  phone: <><rect x="7" y="3" width="10" height="18" rx="2" /><path d="M11 18h2" /></>,
  globe: <><circle cx="12" cy="12" r="8.500" /><path d="M3.500 12h17M12 3.500c5 5 5 12 0 17-5-5-5-12 0-17" /></>,
  sync: <path d="M19 9A7.500 7.500 0 0 0 5.600 8M5 4v4h4M5 15a7.500 7.500 0 0 0 13.400 1M19 20v-4h-4" />,
  restart: <path d="M5 12a7 7 0 1 0 2.200-5.100L5 9M5 4.500V9h4.500" />,
};

export function Icon({ name, size = 21, ...p }: { name: keyof typeof P | string; size?: number } & SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...p}>
      {P[name]}
    </svg>
  );
}

/** The mark: a lyre whose strings are the waveform of a voice. */
export function Lyre({ size = 28, live = false }: { size?: number; live?: boolean }) {
  return (
    <svg className={live ? 'lyre live' : 'lyre'} viewBox="0 0 64 64" width={size} height={size} fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path strokeWidth="6.5" d="M9 9C20 14 8 26 8 37a24 18.5 0 0 0 48 0C56 26 44 14 55 9" />
      <path className="st" strokeWidth="5" d="M24 29v13" />
      <path className="st" strokeWidth="5" d="M32 19v27" />
      <path className="st" strokeWidth="5" d="M40 29v13" />
    </svg>
  );
}
