import { ScanBarcode } from 'lucide-react'
import type { ComponentProps } from 'react'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import { CameraButton } from './CameraScan'

/**
 * A text box that takes typed codes, scanner input (the scanner "types" then presses Enter)
 * and camera scans. `onCode` fires on Enter or a camera scan with the trimmed text.
 */
export function ScanInput({ onCode, clearOnCode, camera = true, className, onKeyDown, ref, ...props }: Omit<ComponentProps<'input'>, 'onSubmit'> & {
  onCode: (code: string) => void
  /** Empty the box after each code (only for uncontrolled boxes). */
  clearOnCode?: boolean
  camera?: boolean
}) {
  return (
    <div className={cn('flex gap-2', className)}>
      <div className="relative flex-1">
        <ScanBarcode className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          ref={ref}
          autoComplete="off"
          spellCheck={false}
          className="pl-8"
          {...props}
          onKeyDown={(e) => {
            onKeyDown?.(e)
            if (e.key !== 'Enter') return
            e.preventDefault()
            const value = e.currentTarget.value.trim()
            if (!value) return
            onCode(value)
            if (clearOnCode) e.currentTarget.value = ''
          }}
        />
      </div>
      {camera && <CameraButton onScan={onCode} />}
    </div>
  )
}
