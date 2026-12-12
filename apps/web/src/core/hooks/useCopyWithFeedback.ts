import { useCallback, useEffect, useRef, useState } from 'react'
import { writeClipboardText } from '@/core/clipboard/write-text'

export function useCopyWithFeedback(durationMs = 2000) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const [copyFailed, setCopyFailed] = useState(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => () => clearTimeout(timerRef.current), [])

  const copy = useCallback(async (text: string, key = 'default'): Promise<boolean> => {
    setCopyFailed(false)
    try {
      await writeClipboardText(text)
      setCopiedKey(key)
      clearTimeout(timerRef.current)
      timerRef.current = setTimeout(() => setCopiedKey(null), durationMs)
      return true
    } catch {
      setCopyFailed(true)
      return false
    }
  }, [durationMs])

  return {
    copiedKey,
    copyFailed,
    isCopied: (key = 'default') => copiedKey === key,
    copy,
  }
}
