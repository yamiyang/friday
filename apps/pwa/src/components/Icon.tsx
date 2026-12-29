import { MorphIcon } from 'morphicons/react'
import type { SVGProps } from 'react'

type MorphIconProps = Parameters<typeof MorphIcon>[0]
type IconExtras = 'icon' | 'label' | 'size' | 'strokeWidth'
/** SVG attributes safe to pass through (MorphIcon's own props excluded). */
type IconSvgAttrs = Omit<SVGProps<SVGSVGElement>, IconExtras | keyof MorphIconProps>

/**
 * Shared action icon built on morphicons (spring-physics SVG morphing).
 * Icons come from `lucide` (IconNode data, on the shared 24×24 grid),
 * so any two can morph into each other smoothly when `icon` changes.
 */
export function Icon({
  icon,
  label,
  size = 15,
  strokeWidth = 2,
  ...rest
}: {
  /** Lucide IconNode data, e.g. `import { Copy } from 'lucide'`. */
  icon: NonNullable<MorphIconProps['icon']>
  /** Accessible name; omit for a purely decorative icon. */
  label?: string
  size?: number | string
  strokeWidth?: number | string
} & IconSvgAttrs) {
  return <MorphIcon icon={icon} size={size} strokeWidth={strokeWidth} label={label} {...rest} />
}
