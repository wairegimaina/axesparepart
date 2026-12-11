import { Camera, Loader2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'

/** Scan a barcode with the phone or laptop camera. Works in every modern browser (needs HTTPS). Mount it only while open. */
export function CameraScanDialog({ open, onClose, onScan, title = 'Scan with camera' }: {
  open: boolean; onClose: () => void; onScan: (code: string) => void; title?: string
}) {
  const video = useRef<HTMLVideoElement>(null)
  const [error, setError] = useState('')
  const [starting, setStarting] = useState(true)

  useEffect(() => {
    if (!open) return
    let stopped = false
    let stop: (() => void) | undefined
    ;(async () => {
      try {
        const { BrowserMultiFormatReader } = await import('@zxing/browser')
        if (stopped || !video.current) return
        const reader = new BrowserMultiFormatReader()
        const controls = await reader.decodeFromConstraints(
          { video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 } } },
          video.current,
          (result, _err, ctl) => {
            if (result && !stopped) {
              stopped = true
              ctl.stop()
              navigator.vibrate?.(60)
              onScan(result.getText())
            }
          },
        )
        stop = () => controls.stop()
        if (stopped) stop()
      } catch (e) {
        const name = (e as Error).name
        setError(name === 'NotAllowedError' ? 'Camera access was blocked. Allow the camera for this site in the browser settings, then try again.'
          : name === 'NotFoundError' ? 'No camera found on this device.'
          : 'The camera could not start. Close other apps using it and try again.')
      } finally {
        setStarting(false)
      }
    })()
    return () => { stopped = true; stop?.() }
  }, [open, onScan])

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>{title}</DialogTitle></DialogHeader>
        {error ? <p className="rounded-lg bg-destructive/10 p-3 text-sm text-destructive">{error}</p> : (
          <div className="relative overflow-hidden rounded-lg bg-black">
            <video ref={video} className="aspect-[4/3] w-full object-cover" muted playsInline />
            <div className="pointer-events-none absolute inset-x-8 top-1/2 h-24 -translate-y-1/2 rounded-lg border-2 border-white/80 shadow-[0_0_0_9999px_rgba(0,0,0,0.35)]" />
            {starting && <span className="absolute inset-0 grid place-items-center text-white"><Loader2 className="size-6 animate-spin" /></span>}
          </div>
        )}
        <p className="text-sm text-muted-foreground">Hold the barcode inside the box. It scans by itself.</p>
        <Button variant="outline" onClick={onClose}>Close</Button>
      </DialogContent>
    </Dialog>
  )
}

export function CameraButton({ onScan, label, className }: { onScan: (code: string) => void; label?: string; className?: string }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button type="button" variant="outline" size={label ? 'default' : 'icon'} className={className} aria-label="Scan with camera" title="Scan with camera" onClick={() => setOpen(true)}>
        <Camera />{label}
      </Button>
      {open && <CameraScanDialog open onClose={() => setOpen(false)} onScan={(c) => { setOpen(false); onScan(c) }} />}
    </>
  )
}
