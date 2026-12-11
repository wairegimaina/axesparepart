import { useEffect, useRef } from 'react'

/**
 * Hears a USB / Bluetooth barcode scanner anywhere on the page. Scanners act as a keyboard:
 * they type the code very fast and press Enter. Keys arriving within `gap` ms of each other
 * and ending in Enter count as a scan; normal typing is slower and is left alone.
 *
 * Typing into a text box is never intercepted: those boxes handle Enter themselves
 * (see ScanInput), so a scan into a focused box still works.
 */
export function useScanner(onScan: (code: string) => void, { enabled = true, gap = 60, minLength = 3 } = {}) {
  const handler = useRef(onScan)
  useEffect(() => { handler.current = onScan })

  useEffect(() => {
    if (!enabled) return
    let buffer = ''
    let last = 0
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null
      if (t && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName))) return
      if (e.ctrlKey || e.metaKey || e.altKey) return
      const now = performance.now()
      if (now - last > gap) buffer = ''
      last = now
      if (e.key === 'Enter' || e.key === 'Tab') {
        if (buffer.length >= minLength) {
          e.preventDefault()
          handler.current(buffer)
        }
        buffer = ''
      } else if (e.key.length === 1) {
        buffer += e.key
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [enabled, gap, minLength])
}
