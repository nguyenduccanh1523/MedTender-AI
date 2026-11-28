'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError } from '../../lib/api/client'
import { analysisEventsUrl } from './api'

export function useLiveAnalysis<T>(slug: string, load: () => Promise<T>, isActive: (data: T) => boolean) {
  const [data, setData] = useState<T>()
  const [error, setError] = useState('')
  const [streaming, setStreaming] = useState(false)
  const refresh = useRef<() => void>(() => undefined)
  const update = useCallback(() => refresh.current(), [])

  useEffect(() => {
    let disposed = false
    let pending = false
    let invalidated = false
    let active = false
    let connected = false
    let poll: ReturnType<typeof setTimeout>

    async function fetchData() {
      if (disposed) return
      clearTimeout(poll)
      if (pending) {
        invalidated = true
        return
      }
      pending = true
      try {
        const next = await load()
        if (disposed) return
        active = isActive(next)
        setData(next)
        setError('')
      } catch (cause) {
        if (!disposed) {
          if (cause instanceof ApiError && [401, 403, 404].includes(cause.status)) setData(undefined)
          setError(cause instanceof Error ? cause.message : 'Không tải được dữ liệu.')
        }
      } finally {
        pending = false
        if (!disposed && invalidated) {
          invalidated = false
          void fetchData()
        } else if (!disposed) {
          poll = setTimeout(fetchData, connected ? 30_000 : active ? 3_000 : 15_000)
        }
      }
    }

    refresh.current = () => { void fetchData() }
    const stream = typeof EventSource === 'undefined' ? null : new EventSource(analysisEventsUrl(slug))
    if (stream) {
      stream.onopen = () => { connected = true; setStreaming(true) }
      stream.addEventListener('changed', fetchData)
      stream.onerror = () => {
        const wasConnected = connected
        connected = false
        setStreaming(false)
        if (wasConnected) void fetchData()
        if (stream.readyState === EventSource.CLOSED) stream.close()
      }
    }
    void fetchData()
    return () => {
      disposed = true
      stream?.close()
      clearTimeout(poll)
    }
  }, [slug, load, isActive])

  return { data, setData, error, streaming, update }
}
