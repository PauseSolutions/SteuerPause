import { LOGO_MARK, LOGO_TEXT } from './logo-paths';

/**
 * Steuer-Pause-Logo als Inline-SVG. Farben kommen aus CSS-Variablen
 * (--logo-mark / --logo-text), damit das Logo im Dunkelmodus oder auf
 * farbigem Grund umgefärbt werden kann.
 */
export function Logo({ variant = 'full', className, title = 'Steuer-Pause' }: { variant?: 'full' | 'mark'; className?: string; title?: string }) {
  return (
    <svg
      className={`logo-svg ${className ?? ''}`}
      viewBox={variant === 'full' ? '96 101 544 282' : '94 101 160 282'}
      role="img"
      aria-label={title}
      xmlns="http://www.w3.org/2000/svg"
    >
      <title>{title}</title>
      {LOGO_MARK.map((d, i) => <path key={`m${i}`} d={d} style={{ fill: 'var(--logo-mark)' }} />)}
      {variant === 'full' && LOGO_TEXT.map((d, i) => <path key={`t${i}`} d={d} style={{ fill: 'var(--logo-text)' }} />)}
    </svg>
  );
}
