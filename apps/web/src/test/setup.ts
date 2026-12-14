import '@testing-library/jest-dom/vitest'
import { afterEach } from 'vitest'

afterEach(async () => {
  const { toast } = await import('@/store/toast.store')
  toast.clear()
})
