import { date, moneyCents } from '@/lib/format'

export interface StatementEntry { date: string; kind: 'sale' | 'payment' | 'return' | 'refund'; number: string; id?: number; description: string; debit: string; credit: string; balance: string }
export interface StatementData { opening: string; closing: string; entries: StatementEntry[] }

/** A customer's account statement on A4: printed in the shop and shown on the link sent by WhatsApp. */
export function StatementPaper({ st, shop, name, phone, from, printedOn }: {
  st: StatementData; shop: { name: string; address: string; phone: string; payment_details: string }
  name: string; phone: string; from?: string; printedOn: string
}) {
  return (
    <div className="bg-white text-[13px] text-black">
      <div className="flex justify-between gap-4 border-b-2 border-black pb-3">
        <div><p className="text-xl font-bold">{shop.name}</p><p>{shop.address}</p><p>{shop.phone}</p></div>
        <div className="text-right"><p className="text-2xl font-semibold uppercase">Statement</p><p>{date(printedOn)}</p>{from && <p>From {date(from)}</p>}</div>
      </div>
      <p className="mt-3 font-semibold">{name}</p>
      <p>{phone}</p>
      <div className="overflow-x-auto">
        <table className="mt-4 w-full border-collapse">
          <thead><tr className="border-b border-black text-left"><th className="py-1 pr-2">Date</th><th className="py-1 pr-2">Ref</th><th className="py-1 pr-2">Details</th><th className="py-1 text-right">Charged</th><th className="py-1 text-right">Paid / back</th><th className="py-1 text-right">Balance</th></tr></thead>
          <tbody>
            {from && <tr className="border-b border-neutral-300"><td className="py-1" colSpan={5}>Balance brought forward</td><td className="py-1 text-right">{moneyCents(st.opening)}</td></tr>}
            {st.entries.map((e, i) => (
              <tr key={i} className="border-b border-neutral-300 align-top">
                <td className="py-1 pr-2 whitespace-nowrap">{date(e.date)}</td><td className="py-1 pr-2 font-mono whitespace-nowrap">{e.number}</td><td className="py-1 pr-2">{e.description}</td>
                <td className="py-1 text-right">{Number(e.debit) ? moneyCents(e.debit) : ''}</td><td className="py-1 text-right">{Number(e.credit) ? moneyCents(e.credit) : ''}</td>
                <td className="py-1 text-right">{moneyCents(e.balance)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-4 text-right text-lg">{Number(st.closing) < 0 ? <>In credit: <b>{moneyCents(-Number(st.closing))}</b></> : <>Balance owing: <b>{moneyCents(st.closing)}</b></>}</p>
      {shop.payment_details && Number(st.closing) > 0 && <p className="mt-4 whitespace-pre-line rounded border border-neutral-400 p-3">{shop.payment_details}</p>}
    </div>
  )
}
