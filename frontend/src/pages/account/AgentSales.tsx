import { useQuery } from '@tanstack/react-query'
import { Copy, MessageCircle, ShoppingBag } from 'lucide-react'
import { Link } from 'react-router-dom'
import { toast } from 'sonner'
import { AgentOrders, AgentStatement, AgentStats, type AgentSalesData } from '@/components/AgentSales'
import { Loading, PageHeader } from '@/components/common'
import { PeriodPicker, usePeriod } from '@/components/PeriodPicker'
import { Button } from '@/components/ui/button'
import { get } from '@/lib/api'
import { shareLink } from '@/lib/referral'

/** A field agent's own page: their link and code, orders they brought, commission. */
export default function AgentSales() {
  const period = usePeriod()
  const q = useQuery({ queryKey: ['my-agent', period.query], queryFn: () => get<AgentSalesData>(`/account/agent/?${period.query}`), placeholderData: (p) => p })
  if (!q.data) return <Loading />
  const d = q.data
  const link = shareLink(d.agent.code)
  const message = `Get genuine motorbike spare parts from Axe, delivered to you. Order here: ${link} (agent code ${d.agent.code})`
  const copy = async (text: string, what: string) => {
    try { await navigator.clipboard.writeText(text); toast.success(`${what} copied`) } catch { toast.error('Could not copy. Select it and copy it yourself.') }
  }
  return (
    <>
      <PageHeader title="My sales" description="You earn commission on the parts in every website order you bring, once the order is completed."
        actions={<Button render={<Link to="/products" />}><ShoppingBag /> Order for a customer</Button>} />
      {!d.agent.is_active && <p className="mb-4 rounded-lg bg-destructive/10 p-3 text-sm text-destructive">Your agent account is switched off, so new orders are not credited to you. Talk to the office.</p>}
      <section className="mb-6 grid gap-4 surface p-5 sm:grid-cols-[auto_1fr]">
        <div>
          <p className="text-xs uppercase tracking-wide text-muted-foreground">Your agent code</p>
          <p className="font-mono text-3xl font-semibold tracking-wider">{d.agent.code}</p>
        </div>
        <div className="grid content-start gap-2">
          <p className="text-sm text-muted-foreground">Customers who open your link, or type your code at checkout, are credited to you. You can also order for a customer yourself: put their name, phone and address in the delivery details.</p>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" onClick={() => copy(link, 'Link')}><Copy /> Copy my link</Button>
            <Button variant="outline" size="sm" onClick={() => copy(d.agent.code, 'Code')}><Copy /> Copy code</Button>
            <Button variant="outline" size="sm" render={<a href={`https://wa.me/?text=${encodeURIComponent(message)}`} target="_blank" rel="noreferrer" />}><MessageCircle /> Share on WhatsApp</Button>
          </div>
          <p className="break-all text-xs text-muted-foreground">{link}</p>
        </div>
      </section>
      <AgentStats data={d} />
      <h2 className="mt-8 mb-3 font-semibold">Orders you brought</h2>
      <AgentOrders rows={d.orders} orderHref={(r) => (r.placed_by_agent ? `/account/orders/${r.number}` : null)} />
      <div className="mt-8 mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">Commission statement</h2>
        <PeriodPicker period={period} />
      </div>
      <AgentStatement data={d} />
    </>
  )
}
