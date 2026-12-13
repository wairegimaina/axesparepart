import * as React from 'react'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'

/**
 * Tidy a typed or pasted code. M-Pesa codes are letters and digits only (e.g. SLK4H7XYZ0);
 * if a whole M-Pesa SMS was pasted, the code is the first 10-character word with both letters and digits.
 */
export function cleanCode(raw: string, mpesa = false): string {
  const up = raw.toUpperCase().trim()
  if (!mpesa) return up.replace(/\s+/g, ' ')
  const fromSms = up.match(/\b(?=[A-Z0-9]*[A-Z])(?=[A-Z0-9]*\d)[A-Z0-9]{10}\b/)
  if (fromSms && up.length > 12) return fromSms[0]
  return up.replace(/[^A-Z0-9]/g, '')
}

/**
 * A box for M-Pesa codes, bank references and PINs.
 * It never rewrites the text while someone is typing: rewriting it on every key fights the phone
 * keyboard's predictive text, which doubles, reorders or wipes letters. Capitals are shown with CSS,
 * and the text is cleaned up once, when the box loses focus.
 */
export function CodeInput({ value, onChange, mpesa = false, className, onBlur, ...props }:
  Omit<React.ComponentProps<'input'>, 'value' | 'onChange'> & { value: string; onChange: (v: string) => void; mpesa?: boolean }) {
  return (
    <Input
      {...props}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onBlur={(e) => { const c = cleanCode(value, mpesa); if (c !== value) onChange(c); onBlur?.(e) }}
      autoCapitalize="characters" autoCorrect="off" autoComplete="off" spellCheck={false} enterKeyHint="done"
      className={cn('font-mono uppercase tracking-wide placeholder:normal-case placeholder:tracking-normal placeholder:font-sans', className)}
    />
  )
}
