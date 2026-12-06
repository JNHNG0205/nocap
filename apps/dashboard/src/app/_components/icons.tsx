// Authored line icons: one 16px grid, one 1.75 stroke, currentColor. Decorative unless given a label.
type P = { className?: string; label?: string }

function Svg({ className = '', label, children }: P & { children: React.ReactNode }) {
  return (
    <svg
      viewBox="0 0 16 16"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`inline-block shrink-0 ${className}`}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      {children}
    </svg>
  )
}

export const IconCheck = (p: P) => <Svg {...p}><path d="M3 8.5l3.2 3L13 4.5" /></Svg>
export const IconCross = (p: P) => <Svg {...p}><path d="M4 4l8 8M12 4l-8 8" /></Svg>
export const IconDash = (p: P) => <Svg {...p}><path d="M4 8h8" /></Svg>
export const IconChevron = (p: P) => <Svg {...p}><path d="M6 3.5L10.5 8 6 12.5" /></Svg>
export const IconArrow = (p: P) => <Svg {...p}><path d="M2.5 8h10M9 4.5L12.5 8 9 11.5" /></Svg>
export const IconBack = (p: P) => <Svg {...p}><path d="M13.5 8h-10M7 4.5L3.5 8 7 11.5" /></Svg>
export const IconCopy = (p: P) => <Svg {...p}><rect x="5.5" y="5.5" width="8" height="8" rx="1" /><path d="M10.5 3.5v-1h-8v8h1" /></Svg>
export const IconExternal = (p: P) => <Svg {...p}><path d="M9.5 2.5h4v4M13.5 2.5L7.5 8.5M11.5 9.5v4h-9v-9h4" /></Svg>
