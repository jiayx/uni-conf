import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { createMemoryRouter, RouterProvider, useLocation } from 'react-router'
import { appRoutes } from './router'

describe('application routes', () => {
  it('keeps every supported page reachable from the root layout', () => {
    const children = appRoutes[0]?.children ?? []
    expect(children.map((route) => route.index ? '/' : `/${String(route.path)}`)).toEqual([
      '/', '/sources', '/nodes', '/collections', '/groups', '/rules',
      '/remote-rule-sets', '/export', '/settings', '/*',
    ])
  })

  it('keeps /collections standalone and redirects legacy /remote-rule-sets while preserving edit params', async () => {
    function EchoLocation() {
      const location = useLocation()
      return <div data-testid="loc">{`${location.pathname}${location.search}`}</div>
    }

    const routes = [
      ...(appRoutes[0]?.children ?? []).map(route => {
        if (route.path === 'collections' || route.path === 'rules') {
          return { ...route, element: <EchoLocation /> }
        }
        return route
      }),
    ]

    const collectionsRouter = createMemoryRouter(routes, { initialEntries: ['/collections?edit=c1'] })
    const { unmount } = render(<RouterProvider router={collectionsRouter} />)
    expect(await screen.findByTestId('loc')).toHaveTextContent('/collections?edit=c1')
    unmount()

    const ruleSetsRouter = createMemoryRouter(routes, { initialEntries: ['/remote-rule-sets?edit=rs1'] })
    render(<RouterProvider router={ruleSetsRouter} />)
    expect(await screen.findByTestId('loc')).toHaveTextContent('/rules?edit=rs1&tab=sets')
  })
})
