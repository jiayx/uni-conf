import { createBrowserRouter, Navigate, useLocation, type RouteObject } from 'react-router'
import { Layout } from '@/components/layout/Layout/Layout'
import { Dashboard } from '@/pages/Dashboard/Dashboard'
import { Sources } from '@/pages/Sources/Sources'
import { Nodes } from '@/pages/Nodes/Nodes'
import { Collections } from '@/pages/Collections/Collections'
import { Groups } from '@/pages/Groups/Groups'
import { Rules } from '@/pages/Rules/Rules'
import { Export } from '@/pages/Export/Export'
import { Settings } from '@/pages/Settings/Settings'
import { NotFound } from '@/pages/NotFound/NotFound'
import { RouteError } from '@/pages/RouteError/RouteError'

function TabRedirect({ to, tab }: { to: string; tab: string }) {
  const { search } = useLocation()
  const params = new URLSearchParams(search)
  params.set('tab', tab)
  return <Navigate to={`${to}?${params.toString()}`} replace />
}

export const appRoutes: RouteObject[] = [
  {
    path: '/',
    element: <Layout />,
    errorElement: <RouteError />,
    children: [
      { index: true, element: <Dashboard /> },
      { path: 'sources', element: <Sources /> },
      { path: 'nodes', element: <Nodes /> },
      { path: 'collections', element: <Collections /> },
      { path: 'groups', element: <Groups /> },
      { path: 'rules', element: <Rules /> },
      { path: 'remote-rule-sets', element: <TabRedirect to="/rules" tab="sets" /> },
      { path: 'export', element: <Export /> },
      { path: 'settings', element: <Settings /> },
      { path: '*', element: <NotFound /> },
    ],
  },
]

export const router = createBrowserRouter(appRoutes)
