import type { ReactNode } from 'react'
import styles from './StatusPage.module.css'

interface StatusPageProps {
  variant?: 'default' | 'error'
  icon: ReactNode
  status: string
  title: string
  description: string
  path: string
  actions: ReactNode
  titleId?: string
}

export function StatusPage({
  variant = 'default',
  icon,
  status,
  title,
  description,
  path,
  actions,
  titleId,
}: StatusPageProps) {
  const isError = variant === 'error'
  const inner = (
    <>
      {isError ? <div className={styles.iconWrap}>{icon}</div> : icon}
      <div className={`${styles.status} ${isError ? styles.statusError : ''}`}>{status}</div>
      <h1 className={`${styles.title} ${isError ? styles.titleError : ''}`} id={titleId}>{title}</h1>
      <p className={styles.description}>{description}</p>
      <code className={styles.path}>{path}</code>
      <div className={styles.actions}>{actions}</div>
    </>
  )

  if (isError) {
    return (
      <main className={`${styles.page} ${styles.fullscreen}`}>
        <section className={`${styles.content} ${styles.panel}`} role="alert" aria-labelledby={titleId}>
          {inner}
        </section>
      </main>
    )
  }

  return (
    <section className={styles.page}>
      <div className={styles.content}>{inner}</div>
    </section>
  )
}

export { styles as statusPageStyles }
