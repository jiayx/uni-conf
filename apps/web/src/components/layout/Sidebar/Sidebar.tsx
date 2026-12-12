import { NavLink } from 'react-router'
import { useTranslation } from 'react-i18next'
import { WorkspaceSwitcher } from '@/components/workspaces/WorkspaceSwitcher'
import { SvgIcon, type IconName } from '@/components/ui/Icons/Icons'
import styles from './Sidebar.module.css'

const NAV_ITEMS: Array<{ path: string; label: string; icon: IconName; end?: boolean }> = [
  { path: '/', label: 'nav.dashboard', icon: 'dashboard', end: true },
  { path: '/sources', label: 'nav.sources', icon: 'sources' },
  { path: '/nodes', label: 'nav.nodes', icon: 'nodes' },
  { path: '/collections', label: 'nav.collections', icon: 'collections' },
  { path: '/groups', label: 'nav.groups', icon: 'groups' },
  { path: '/rules', label: 'nav.rules', icon: 'rules' },
  { path: '/remote-rule-sets', label: 'nav.remote_rule_sets', icon: 'remoteRuleSets' },
  { path: '/export', label: 'nav.export', icon: 'export' },
  { path: '/settings', label: 'nav.settings', icon: 'settings' },
]

interface SidebarProps {
  isMobile?: boolean
  isOpen?: boolean
  onClose?: () => void
}

export function Sidebar({ isMobile = false, isOpen, onClose }: SidebarProps) {
  const { t } = useTranslation()

  const handleNavClick = () => {
    if (onClose && isMobile) onClose()
  }

  return (
    <aside
      id="primary-navigation"
      className={`${styles.sidebar} ${isOpen ? styles.open : ''}`}
      role={isMobile ? 'dialog' : undefined}
      aria-modal={isMobile && isOpen ? true : undefined}
      aria-hidden={isMobile && !isOpen ? true : undefined}
      aria-label={t('nav.primary_navigation')}
    >
      <div className={styles.logo}>
        <div className={styles.logoTitle}>
          <img className={styles.logoIcon} src="/favicon.svg?v=13" alt="" width="32" height="32" />
          <div className={styles.logoText}>UniConf</div>
          <div className={styles.version}>v0.1.0</div>
        </div>
        <div className={styles.slogan}>{t('app.slogan')}</div>
        {isMobile && (
          <button
            type="button"
            className={styles.closeButton}
            onClick={onClose}
            aria-label={t('nav.close_menu')}
          >
            <SvgIcon name="close" />
          </button>
        )}
      </div>
      <nav className={styles.nav}>
        {NAV_ITEMS.map(({ path, label, icon, end }) => (
          <NavLink
            key={path}
            to={path}
            end={end}
            onClick={handleNavClick}
            className={({ isActive }) => `${styles.navItem} ${isActive ? styles.active : ''}`}
          >
            <SvgIcon name={icon} className={styles.navIcon} />
            <span className={styles.navLabel}>{t(label)}</span>
          </NavLink>
        ))}
      </nav>
      <div className={styles.footer}>
        <WorkspaceSwitcher />
      </div>
    </aside>
  )
}
