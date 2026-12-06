const P: Record<string, string> = {
  overview: 'M3 13h8V3H3v10zm0 8h8v-6H3v6zm10 0h8V11h-8v10zm0-18v6h8V3h-8z',
  globe: 'M12 2a10 10 0 100 20 10 10 0 000-20zm0 0c2.8 2.6 4 6 4 10s-1.2 7.4-4 10m0-20c-2.8 2.6-4 6-4 10s1.2 7.4 4 10M2 12h20',
  conj: 'M4 18L18 4M8 20L20 8M6 6l1.5 1.5M16.5 16.5L18 18',
  intel: 'M3 20l5-7 4 4 5-9 4 6',
  maneuver: 'M4 17c4 0 4-10 8-10s4 10 8 10M12 3v4',
  debris: 'M5 7h2v2H5zM10 4h2v2h-2zM16 8h2v2h-2zM7 14h2v2H7zM13 12h2v2h-2zM17 16h2v2h-2zM10 18h2v2h-2z',
  reentry: 'M4 4l9 9M13 13l2 6 2-2 2 2-6-15-6 2 2 2-2 2 6 3',
  const: 'M12 5a2 2 0 100-4 2 2 0 000 4zM5 21a2 2 0 100-4 2 2 0 000 4zm14 0a2 2 0 100-4 2 2 0 000 4zM12 5L5 17M12 5l7 12M5 19h14',
  catalog: 'M4 5h16M4 10h16M4 15h10M4 20h7',
  sim: 'M9 3h6M10 3v6l-5 9a2 2 0 002 3h10a2 2 0 002-3l-5-9V3M7 14h10',
  ai: 'M12 3l1.8 4.6L18 9l-4.2 1.4L12 15l-1.8-4.6L6 9l4.2-1.4L12 3zM18 15l.9 2.1L21 18l-2.1.9L18 21l-.9-2.1L15 18l2.1-.9L18 15z',
  report: 'M7 3h7l5 5v13H7V3zm7 0v5h5M10 13h6M10 17h6',
  sources: 'M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zm0 0v6c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6',
  settings: 'M12 15a3 3 0 100-6 3 3 0 000 6zM19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.8-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00.3-1.8 1.7 1.7 0 00-1.5-1H3a2 2 0 110-4h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.8.3H9a1.7 1.7 0 001-1.5V3a2 2 0 114 0v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.8V9a1.7 1.7 0 001.5 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z',
  search: 'M11 19a8 8 0 100-16 8 8 0 000 16zm10 2l-4.3-4.3',
  bell: 'M18 8a6 6 0 10-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 01-3.4 0',
  menu: 'M3 6h18M3 12h18M3 18h18',
  close: 'M6 6l12 12M18 6L6 18',
  play: 'M7 4v16l13-8L7 4z',
  pause: 'M7 4h3v16H7zM14 4h3v16h-3z',
  target: 'M12 21a9 9 0 100-18 9 9 0 000 18zm0-5a4 4 0 100-8 4 4 0 000 8zm0-13v3m0 12v3M3 12h3m12 0h3',
  download: 'M12 3v12m0 0l-5-5m5 5l5-5M4 21h16',
  upload: 'M12 21V9m0 0l-5 5m5-5l5 5M4 3h16',
  refresh: 'M20 11a8 8 0 10-2.3 5.7M20 4v7h-7',
  arrow: 'M5 12h14m-6-6l6 6-6 6',
  alert: 'M12 9v4m0 4h.01M10.3 3.9L1.8 18a2 2 0 001.7 3h17a2 2 0 001.7-3L13.7 3.9a2 2 0 00-3.4 0z',
  check: 'M5 13l4 4L19 7',
  info: 'M12 21a9 9 0 100-18 9 9 0 000 18zm0-12h.01M11 12h1v5h1',
  x: 'M18 6L6 18M6 6l12 12',
  diamond: 'M12 2l10 10-10 10L2 12 12 2z',
};

export function Icon({ name, size, title }: { name: keyof typeof P | string; size?: number; title?: string }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth={1.6}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden={title ? undefined : true} role={title ? 'img' : undefined}>
      {title && <title>{title}</title>}
      <path d={P[name] ?? P.info} />
    </svg>
  );
}
