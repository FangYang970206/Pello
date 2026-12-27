export const CHEVRON_PATH = 'M9 6l6 6-6 6'

const PATHS = {
  list: 'M8 6h13M8 12h13M8 18h13M3 6h1M3 12h1M3 18h1',
  filter: 'M4 5h16l-6 7v6l-4 2v-8z',
  snippets: 'M16 4H8a2 2 0 0 0-2 2v14l6-3 6 3V6a2 2 0 0 0-2-2zM9 8h6M9 11h6',
  edit: 'm14 6 4 4m-13 9 4-1 11-11-3-3L6 15z',
  tree: 'M4 3v13a2 2 0 0 0 2 2h3M4 8h5M10 5h10v6H10zM10 15h10v6H10z',
  info: 'M12 8h.01M12 11v6M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0',
  help: 'M9 9a3 3 0 0 1 6 0c0 2-3 2.5-3 4M12 17h.01M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0',
  external: 'M14 3h7v7M21 3l-10 10M10 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-5',
  'match-case': 'M3 18 8 6l5 12M5 14h6M16 10c4-2 5 0 5 2v6M21 13h-3a2.5 2.5 0 0 0 0 5h3',
  'whole-word': 'M2 7v12h20V7M6 13l2-6 2 6M6.8 11h2.4M13 7v6h2a1.5 1.5 0 0 0 0-3h-2M13 7h2a1.5 1.5 0 0 1 0 3',
  regex: 'M15 4v10M10.7 6.5l8.6 5M10.7 11.5l8.6-5M5 17h2v2H5z',
  up: 'M12 20V4M5 11l7-7 7 7',
  home: 'M3 10l9-7 9 7M5 9v12h14V9M9 21v-8h6v8',
  download: 'M12 3v12M7 10l5 5 5-5M4 16v4h16v-4',
  plus: 'M12 5v14M5 12h14',
  more: 'M6.75 12a1.75 1.75 0 1 1-3.5 0 1.75 1.75 0 1 1 3.5 0M13.75 12a1.75 1.75 0 1 1-3.5 0 1.75 1.75 0 1 1 3.5 0M20.75 12a1.75 1.75 0 1 1-3.5 0 1.75 1.75 0 1 1 3.5 0',
  terminal: 'M4 17l6-5-6-5M12 19h8',
  folder: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
  github: 'M12 2a10 10 0 0 0-3.16 19.49c.5.09.68-.22.68-.48v-1.86c-2.78.6-3.37-1.18-3.37-1.18-.45-1.16-1.11-1.47-1.11-1.47-.91-.62.07-.61.07-.61 1 .07 1.53 1.03 1.53 1.03.9 1.53 2.35 1.09 2.93.83.09-.65.35-1.09.64-1.34-2.22-.25-4.56-1.11-4.56-4.95 0-1.1.39-1.99 1.03-2.69-.1-.26-.45-1.28.1-2.66 0 0 .84-.27 2.75 1.03A9.6 9.6 0 0 1 12 6.78c.85 0 1.71.12 2.51.34 1.91-1.3 2.75-1.03 2.75-1.03.55 1.38.2 2.4.1 2.66.64.7 1.03 1.59 1.03 2.69 0 3.85-2.34 4.7-4.57 4.95.36.31.68.92.68 1.85v2.77c0 .27.18.58.69.48A10 10 0 0 0 12 2z',
  'folder-open': 'M3 10V7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v1M5 19h13a2 2 0 0 0 1.9-1.4l2-6A1.2 1.2 0 0 0 20.8 10H6a2 2 0 0 0-1.9 1.4L2.5 17a1.5 1.5 0 0 0 1.4 2H5z',
  settings:
    'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z',
  laptop: 'M4 6a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v9H4zM2 18h20',
  server: 'M4 4h16v6H4zM4 14h16v6H4zM8 7h.01M8 17h.01',
  branch: 'M6 3v12M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM18 9a9 9 0 0 1-9 9',
  file: 'M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5',
  chev: CHEVRON_PATH,
  x: 'M18 6L6 18M6 6l12 12',
  minus: 'M5 12h14',
  square: 'M6 6h12v12H6z',
  split: 'M4 5h16v14H4zM12 5v14',
  unified: 'M4 5h16v14H4zM8 9h8M8 12h8M8 15h8',
  save: 'M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h12l4 4v12a2 2 0 0 1-2 2zM7 3v6h10V3M7 21v-8h10v8',
  undo: 'M9 5 3 11l6 6M3 11h11a6 6 0 0 1 6 6v2',
  revert: 'M3 4v6h6M3 10l3.5-3.5A8 8 0 1 1 5 16',
  panel: 'M4 5h16v14H4zM15 5v14',
  stop: 'M7 7h10v10H7z',
  refresh: 'M20 11a8 8 0 0 0-14.9-3.9L4 9M4 4v5h5M4 13a8 8 0 0 0 14.9 3.9L20 15M20 20v-5h-5',
  play: 'M7 5l12 7-12 7z',
  send: 'M22 2 15 22l-4-9-9-4 20-7ZM22 2 11 13',
  check: 'M5 12l5 5L20 7',
  palette: 'M12 21a9 9 0 1 1 9-9c0 2.5-2 3-3.5 3H16a2 2 0 0 0-1.5 3.3A1.6 1.6 0 0 1 12 21zM7.5 11h.01M10 7.5h.01M14.5 7.5h.01',
  puzzle: 'M10 4a2 2 0 1 1 4 0v2h4v4h-2a2 2 0 1 0 0 4h2v4h-4v-2a2 2 0 1 0-4 0v2H6v-4H4a2 2 0 1 1 0-4h2V6h4z',
  key: 'M3 7h18v10H3zM7 11h.01M11 11h.01M15 11h.01M8 14h8',
  cpu: 'M7 7h10v10H7zM10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4',
  back: 'M15 6l-6 6 6 6',
  sliders: 'M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0M16 4v4M10 10v4M18 16v4',
  eye: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  trash: 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3',
  open: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v1H7l-4 9z',
  search: 'M10 17a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM15 15l6 6',
  replace: 'M3 6h10M10 3l3 3-3 3M4 14h5v6H4zM15 14h5v6h-5z',
  'replace-all': 'M3 5h10M10 2l3 3-3 3M3 10h10M10 7l3 3-3 3M4 16h5v5H4zM15 16h5v5h-5z',
  changes: 'M15 18a3 3 0 1 0 6 0 3 3 0 0 0-6 0zM3 6a3 3 0 1 0 6 0 3 3 0 0 0-6 0zM13 6h3a2 2 0 0 1 2 2v7M11 18H8a2 2 0 0 1-2-2V9',
  pin: 'M9 4h6l-1 6 3 3v2h-4v5l-1 1-1-1v-5H6v-2l3-3z'
} as const

export type IconName = keyof typeof PATHS

export function Icon({ name, className = '' }: { name: IconName; className?: string }) {
  const filled = ['more', 'folder', 'folder-open', 'github'].includes(name)
  return (
    <svg className={`i ${className}`} viewBox="0 0 24 24" aria-hidden="true">
      <path d={PATHS[name]} fill={filled ? 'currentColor' : undefined} stroke={filled ? 'none' : undefined} />
    </svg>
  )
}

export function Mark({ letter, color, size = '' }: { letter: string; color: string; size?: '' | 'md' | 'lg' }) {
  return (
    <span className={`mark ${size}`} style={{ background: color }} aria-hidden="true">
      {letter}
    </span>
  )
}
