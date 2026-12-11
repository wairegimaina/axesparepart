import { useQuery } from '@tanstack/react-query'
import { Printer } from 'lucide-react'
import { useEffect } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { useParams } from 'react-router-dom'
import { Loading } from '@/components/common'
import { StatementPaper, type StatementData } from '@/components/shop/StatementPaper'
import { Button } from '@/components/ui/button'
import { get } from '@/lib/api'
import { date, money } from '@/lib/format'
import { printHtml } from '@/lib/print'
import type { ShopDoc } from '@/lib/shop'

interface Shared extends StatementData { customer: { name: string; phone: string }; shop: ShopDoc['shop']; printed_at: string; overdue: string }

/** A customer's statement, opened from the WhatsApp link. */
export default function SharedStatement() {
  const { token } = useParams()
  const st = useQuery({ queryKey: ['shared-statement', token], queryFn: () => get<Shared>(`/shop/public/statement/${token}/`), retry: false })
  useEffect(() => {
    if (st.data) document.title = `Statement · ${st.data.customer.name} · ${st.data.shop.name}`
  }, [st.data])
  if (st.isLoading) return <Loading />
  if (!st.data) return <div className="grid min-h-svh place-items-center p-6 text-center"><p>This link isn't valid. Ask the shop to send it again.</p></div>
  const d = st.data
  const paper = <StatementPaper st={d} shop={d.shop} name={d.customer.name} phone={d.customer.phone} printedOn={d.printed_at} />
  return (
    <div className="min-h-svh bg-muted/40 px-3 py-6">
      <div className="mx-auto max-w-3xl">
        <div className="mb-3 flex justify-end">
          <Button onClick={() => printHtml(renderToStaticMarkup(paper), '@media print { @page { size: A4; margin: 14mm; } }')}><Printer /> Print / save as PDF</Button>
        </div>
        <div className="hidden rounded-xl bg-white p-8 shadow-sm sm:block">{paper}</div>
        <PhoneView d={d} />
      </div>
    </div>
  )
}

/** The same statement as a simple list, for reading on a phone. */
function PhoneView({ d }: { d: Shared }) {
  const owes = Number(d.closing)
  return (
    <div className="grid gap-3 sm:hidden">
      <section className="rounded-xl bg-white p-4 shadow-sm">
        <p className="text-lg font-bold">{d.shop.name}</p>
        <p className="text-sm text-muted-foreground">{[d.shop.phone, d.shop.address].filter(Boolean).join(' · ')}</p>
        <p className="mt-3 text-sm">Statement for <b>{d.customer.name}</b>, {date(d.printed_at)}</p>
        <p className="mt-3 text-sm text-muted-foreground">{owes < 0 ? 'In credit' : 'Balance owing'}</p>
        <p className="text-3xl font-bold tabular-nums">{money(Math.abs(owes))}</p>
        {Number(d.overdue) > 0 && <p className="text-sm font-medium text-destructive">{money(d.overdue)} is overdue</p>}
      </section>
      {owes > 0 && d.shop.payment_details && (
        <section className="rounded-xl bg-white p-4 text-sm shadow-sm">
          <p className="text-xs font-semibold uppercase text-muted-foreground">How to pay</p>
          <p className="whitespace-pre-line">{d.shop.payment_details}</p>
        </section>
      )}
      <section className="rounded-xl bg-white shadow-sm">
        <ul className="divide-y">
          {[...d.entries].reverse().map((e, i) => (
            <li key={i} className="flex justify-between gap-3 p-3 text-sm">
              <span className="min-w-0">
                <span className="block font-medium">{e.description}</span>
                <span className="block text-xs text-muted-foreground">{date(e.date)} · {e.number}</span>
              </span>
              <span className="shrink-0 text-right tabular-nums">
                <span className={Number(e.credit) ? 'block text-emerald-700' : 'block'}>{Number(e.credit) ? `− ${money(e.credit)}` : `+ ${money(e.debit)}`}</span>
                <span className="block text-xs text-muted-foreground">bal. {money(e.balance)}</span>
              </span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  )
}
