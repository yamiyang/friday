import { createElement, type SVGProps } from 'react'
import type { IconNode } from 'lucide'

// Shape data goes to the scene reconciler. No SVG element is mounted in the document.
export function Icon({
  icon,
  label,
  size = 15,
  strokeWidth = 2,
  ...rest
}: SVGProps<SVGSVGElement> & { icon: IconNode; label?: string; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      stroke="currentColor"
      fill="none"
      strokeWidth={strokeWidth}
      aria-label={label}
      {...rest}
    >
      {icon.map(([type, attrs], i) => createElement(type, { ...attrs, key: i }))}
    </svg>
  )
}
