import { useCallback, useEffect, useRef, useState } from 'react'
import { writeClipboardText } from '@/core/clipboard/write-text'
import { toast } from '@/store/toast.store'
import i18n from '@/i18n'

export function useCopyWithFeedback(durationMs = 2000) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const [copyFailed, setCopyFailed] = useState(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => () => clearTimeout(timerRef.current), [])

  const copy = useCallback(async (text: string, key = 'default', options?: { silent?: boolean }): Promise<boolean> => {
    setCopyFailed(false)
    try {
      await writeClipboardText(text)
      setCopiedKey(key)
      clearTimeout(timerRef.current)
      timerRef.current = setTimeout(() => setCopiedKey(null), durationMs)
      if (!options?.silent) toast.success(i18n.t('common.copied'))
      return true
    } catch {
      setCopyFailed(true)
      toast.error(i18n.t('common.clipboard_copy_failed'))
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
