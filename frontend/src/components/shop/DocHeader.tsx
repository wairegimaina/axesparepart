import type { ReactNode } from 'react'
import { date } from '@/lib/format'

export const WEBSITE = 'www.axespareparts.com'

/**
 * The navy branded band at the top of every A4 document (receipt, invoice, quotation, order, statement):
 * the AXE logo and shop name on the left; the title, date, website and contacts on the right.
 * Colours print as they are (print-color-adjust is set in printHtml).
 */
export function DocHeader({ title, when, shop, children }: {
  title: string
  when: string
  shop: { name: string; phone?: string; email?: string }
  /** Extra lines under the date: document number, due date and the like. */
  children?: ReactNode
}) {
  return (
    <div className="flex flex-col items-center justify-between gap-4 bg-[#0b1b3f] px-5 py-5 text-white sm:flex-row sm:gap-6 sm:px-7" style={{ printColorAdjust: 'exact', WebkitPrintColorAdjust: 'exact' }}>
      <div className="flex shrink-0 flex-col items-center gap-1.5">
        <img src="/logo.webp" alt="AXE Genuine Spare" width={520} height={425} className="h-20 w-auto sm:h-[104px]" />
        <p className="text-center text-[12px] font-bold tracking-[0.18em] text-[#facc15] uppercase sm:text-[13px]">{shop.name}</p>
      </div>
      <div className="min-w-0 text-center text-[13px] leading-relaxed break-words sm:text-right">
        <p className="mb-1.5 text-[26px] leading-none sm:text-[32px] font-bold tracking-[0.12em] uppercase">{title}</p>
        <p className="text-white/85">Date: {date(when)}</p>
        {children && <div className="text-white/85">{children}</div>}
        <p className="font-semibold text-[#7cb4ff]">{WEBSITE}</p>
        {shop.phone && <p className="font-semibold text-[#7cb4ff]">Shop: {shop.phone}</p>}
        {shop.email && <p className="font-semibold text-[#7cb4ff]">{shop.email}</p>}
      </div>
    </div>
  )
}
