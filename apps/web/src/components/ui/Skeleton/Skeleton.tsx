import type { CSSProperties } from 'react'
import styles from './Skeleton.module.css'

export function Skeleton({ width = '100%', height = '1rem', radius, className = '' }: {
  width?: string | number
  height?: string | number
  radius?: string
  className?: string
}) {
  const style: CSSProperties = { width, height, ...(radius ? { borderRadius: radius } : {}) }
  return <span className={`${styles.block} ${className}`} style={style} aria-hidden="true" />
}

export function CardGridSkeleton({ count = 3 }: { count?: number }) {
  return (
    <div className={styles.cardGrid} aria-busy="true" aria-hidden="true">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className={styles.card}>
          <div className={styles.row}>
            <Skeleton width="52%" height="1.1rem" />
            <Skeleton width="3.5rem" height="1.25rem" radius="9999px" />
          </div>
          <Skeleton width="82%" height="0.85rem" />
          <div className={styles.row}>
            <Skeleton width="30%" height="0.8rem" />
            <Skeleton width="24%" height="0.8rem" />
          </div>
        </div>
      ))}
    </div>
  )
}

export function ListSkeleton({ count = 4 }: { count?: number }) {
  return (
    <div className={styles.list} aria-busy="true" aria-hidden="true">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className={styles.card}>
          <div className={styles.row}>
            <Skeleton width="38%" height="1.05rem" />
            <Skeleton width="6rem" height="1.5rem" />
          </div>
          <Skeleton width="64%" height="0.8rem" />
        </div>
      ))}
    </div>
  )
}

export function TableSkeleton({ rows = 6, cols = 5 }: { rows?: number; cols?: number }) {
  const widths = ['28%', '16%', '22%', '16%', '12%', '10%']
  return (
    <div className={styles.table} aria-busy="true" aria-hidden="true">
      {Array.from({ length: rows }, (_, r) => (
        <div
          key={r}
          className={styles.tableRow}
          style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}
        >
          {Array.from({ length: cols }, (_, c) => (
            <Skeleton key={c} width={r === 0 ? '60%' : widths[c % widths.length]!} height={r === 0 ? '0.75rem' : '0.9rem'} />
          ))}
        </div>
      ))}
    </div>
  )
}

export function StatsGridSkeleton({ count = 6 }: { count?: number }) {
  return (
    <div className={styles.statsGrid} aria-busy="true" aria-hidden="true">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className={styles.statCard}>
          <Skeleton width="2.25rem" height="2.25rem" radius="var(--radius-md)" />
          <div className={styles.statBody}>
            <Skeleton width="45%" height="1.35rem" />
            <Skeleton width="72%" height="0.78rem" />
          </div>
        </div>
      ))}
    </div>
  )
}

export function FormSkeleton({ fields = 4 }: { fields?: number }) {
  return (
    <div className={styles.form} aria-busy="true" aria-hidden="true">
      {Array.from({ length: fields }, (_, i) => (
        <div key={i} className={styles.list}>
          <Skeleton width="28%" height="0.8rem" />
          <Skeleton width="100%" height="2.35rem" radius="var(--radius-md)" />
        </div>
      ))}
    </div>
  )
}

export function CodeSkeleton({ lines = 10 }: { lines?: number }) {
  const widths = ['48%', '72%', '64%', '88%', '55%', '78%', '42%', '84%', '60%', '50%']
  return (
    <div className={styles.code} aria-busy="true" aria-hidden="true">
      {Array.from({ length: lines }, (_, i) => (
        <Skeleton key={i} width={widths[i % widths.length]!} height="0.82rem" />
      ))}
    </div>
  )
}
