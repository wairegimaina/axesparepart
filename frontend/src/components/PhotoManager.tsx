import { ImagePlus, Loader2, Star, Trash2 } from 'lucide-react'
import { useRef, useState } from 'react'
import { toast } from 'sonner'
import { Checkbox } from '@/components/ui/checkbox'
import { del, post } from '@/lib/api'
import { IMAGE_ACCEPT, MAX_IMAGE_MB, MAX_PRODUCT_IMAGES, uploadImages } from '@/lib/imageUpload'
import type { Image } from '@/lib/types'
import { cn } from '@/lib/utils'

export type ManagedPhoto = Image & { editable: boolean }

/**
 * Photo grid for a product: every photo has a delete button that is always visible
 * (hover-only controls can't be reached on phones), a "make cover" button, and the last
 * tile is a drop zone / picker for new photos.
 *
 * `basePath` is the images endpoint, e.g. `/admin/products/12/images/`; delete hits
 * `{basePath}{id}/` and cover hits `{basePath}{id}/cover/`.
 */
export function PhotoManager({
  photos, basePath, canUpload, remaining, onChange, note,
}: {
  photos: ManagedPhoto[]
  basePath: string
  canUpload: boolean
  /** How many more photos fit. */
  remaining: number
  onChange: () => void
  note?: string
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [cutout, setCutout] = useState(true)
  const [uploading, setUploading] = useState(false)
  const [working, setWorking] = useState<number | null>(null)
  const [confirming, setConfirming] = useState<number | null>(null)
  const [dragging, setDragging] = useState(false)

  const add = async (files: File[]) => {
    if (!files.length || uploading) return
    setUploading(true)
    try {
      if (await uploadImages(basePath, files, remaining, { removeBackground: cutout })) onChange()
    } finally {
      setUploading(false)
    }
  }

  const act = async (id: number, fn: () => Promise<unknown>, done: string) => {
    setWorking(id)
    try {
      await fn()
      toast.success(done)
      onChange()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setWorking(null)
      setConfirming(null)
    }
  }

  // Photos the user can't edit (shared catalogue photos) come first and can't be moved;
  // "cover" re-orders the user's own group, whose first photo is already its cover.
  const coverId = photos.find((p) => p.editable)?.id

  return (
    <div
      className="grid gap-3"
      onDragOver={(e) => { if (canUpload) { e.preventDefault(); setDragging(true) } }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false) }}
      onDrop={(e) => {
        if (!canUpload) return
        e.preventDefault()
        setDragging(false)
        add(Array.from(e.dataTransfer.files))
      }}
    >
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {photos.map((img) => {
          const busy = working === img.id
          return (
            <div key={img.id} className="flex flex-col overflow-hidden rounded-lg border bg-muted">
              <a href={img.url} target="_blank" rel="noreferrer" className="relative block aspect-square">
                <img src={img.url} alt="" className="h-full w-full object-contain p-1" />
                {img.id === photos[0].id && (
                  <span className="absolute top-1.5 left-1.5 rounded bg-primary px-1.5 py-0.5 text-[10px] font-medium text-primary-foreground">Cover</span>
                )}
                {busy && <span className="absolute inset-0 grid place-items-center bg-background/60"><Loader2 className="size-5 animate-spin" /></span>}
              </a>
              {img.editable && (
                confirming === img.id ? (
                  <div className="flex border-t bg-background text-xs">
                    <button type="button" disabled={busy} className="flex-1 py-2 font-medium text-destructive hover:bg-destructive/10"
                      onClick={() => act(img.id, () => del(`${basePath}${img.id}/`), 'Photo deleted')}>
                      Delete
                    </button>
                    <button type="button" className="flex-1 border-l py-2 hover:bg-muted" onClick={() => setConfirming(null)}>Keep</button>
                  </div>
                ) : (
                  <div className="flex border-t bg-background text-xs">
                    {img.id !== coverId && (
                      <button type="button" disabled={working !== null} title="Show this photo first"
                        className="flex flex-1 items-center justify-center gap-1 py-2 hover:bg-muted"
                        onClick={() => act(img.id, () => post(`${basePath}${img.id}/cover/`), 'Cover photo set')}>
                        <Star className="size-3.5" /> Cover
                      </button>
                    )}
                    <button type="button" disabled={working !== null} aria-label="Delete photo"
                      className={cn('flex flex-1 items-center justify-center gap-1 py-2 text-destructive hover:bg-destructive/10', img.id !== coverId && 'border-l')}
                      onClick={() => setConfirming(img.id)}>
                      <Trash2 className="size-3.5" /> Delete
                    </button>
                  </div>
                )
              )}
            </div>
          )
        })}
        {canUpload && remaining > 0 && (
          <button
            type="button"
            disabled={uploading}
            onClick={() => inputRef.current?.click()}
            className={cn(
              'flex aspect-square flex-col items-center justify-center gap-1.5 rounded-lg border-2 border-dashed text-sm text-muted-foreground transition-colors hover:border-primary hover:text-foreground',
              dragging && 'border-primary bg-primary/5 text-foreground',
            )}
          >
            {uploading ? <Loader2 className="size-6 animate-spin" /> : <ImagePlus className="size-6" />}
            <span>{uploading ? 'Uploading…' : photos.length ? 'Add more' : 'Add photos'}</span>
            <span className="text-xs">or drop here</span>
          </button>
        )}
      </div>
      <input
        ref={inputRef}
        type="file"
        accept={IMAGE_ACCEPT}
        multiple
        className="hidden"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? [])
          e.target.value = ''
          add(files)
        }}
      />
      {canUpload && (
        <div className="grid gap-1.5">
          <label className="flex items-center gap-2 text-sm"><Checkbox checked={cutout} onCheckedChange={(v) => setCutout(!!v)} /> Remove backgrounds</label>
          <p className="text-xs text-muted-foreground">
            Select or drop several at once. JPG, PNG or WebP, up to {MAX_IMAGE_MB} MB each, {MAX_PRODUCT_IMAGES} photos max.
            The cover photo is shown first in the shop. Untick "Remove backgrounds" to keep the original background.
          </p>
          {note && <p className="text-xs text-muted-foreground">{note}</p>}
        </div>
      )}
    </div>
  )
}
