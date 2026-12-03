import { useCallback, useEffect, useRef, useState } from 'react'
import { hasMessageFragment, t } from '../shared/i18n'
import type { TransferSnapshot } from '../shared/types'
import { TRANSFER_SUCCESS_DURATION, transferSucceeded } from './UploadStatus'

export function useTransferFeedback(onFinished: () => void) {
  const [transferStates, setTransferStates] = useState<Record<string, TransferSnapshot>>({})
  const uploadDismissTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  const dismissTransfer = useCallback((id: string) => {
    clearTimeout(uploadDismissTimers.current.get(id))
    uploadDismissTimers.current.delete(id)
    setTransferStates((current) => { const next = { ...current }; delete next[id]; return next })
    void window.awb.transferDismiss(id).catch((error: unknown) => console.error(t("清理传输记录失败"), error))
  }, [])
  useEffect(() => {
    const timers = uploadDismissTimers.current
    const unsubscribe = window.awb.onTransfer((snapshot) => {
      if (snapshot.state === 'completed' || snapshot.state === 'cancelled') onFinished()
      if (snapshot.state === 'cancelled' && !snapshot.warnings?.length && !snapshot.items.some((item) => hasMessageFragment(item.error, '保留于'))) { dismissTransfer(snapshot.id); return }
      setTransferStates((current) => ({ ...current, [snapshot.id]: snapshot }))
      if (transferSucceeded(snapshot)) {
        if (!timers.has(snapshot.id)) timers.set(snapshot.id, setTimeout(() => dismissTransfer(snapshot.id), TRANSFER_SUCCESS_DURATION))
      } else {
        clearTimeout(timers.get(snapshot.id)); timers.delete(snapshot.id)
      }
    })
    return () => { unsubscribe(); for (const timer of timers.values()) clearTimeout(timer); timers.clear() }
  }, [dismissTransfer, onFinished])
  return { transferStates, dismissTransfer }
}
