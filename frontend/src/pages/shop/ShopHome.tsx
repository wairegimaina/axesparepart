import { Download, MonitorSmartphone, Share, SquarePlus } from 'lucide-react'
import { Link } from 'react-router-dom'
import { PageHeader } from '@/components/common'
import { Button } from '@/components/ui/button'
import { useMe } from '@/hooks/useAuth'
import { useInstallApp } from '@/lib/installApp'
import { LIVE_PHASE, SHOP_SECTIONS } from './sections'

export default function ShopHome() {
  const { data: me } = useMe()
  return (
    <>
      <PageHeader title="My Shop" description={`Welcome${me?.full_name ? `, ${me.full_name.split(' ')[0]}` : ''}. Everything for running the shop counter.`} />
      <InstallCard />
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {SHOP_SECTIONS.map((s) => (
          <Link key={s.to} to={s.to} className="group flex gap-3 rounded-xl border bg-card p-4 transition hover:border-primary/50 hover:shadow-sm">
            <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
              <s.icon className="size-5" />
            </span>
            <span className="min-w-0">
              <span className="flex items-center gap-2 font-medium">
                {s.label}
                {s.phase > LIVE_PHASE && <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium tracking-wide text-muted-foreground uppercase">Soon</span>}
              </span>
              <span className="mt-0.5 block text-sm text-muted-foreground">{s.description}</span>
            </span>
          </Link>
        ))}
      </div>
    </>
  )
}

function InstallCard() {
  const { state, install } = useInstallApp()
  if (state === 'installed') return null
  return (
    <div className="mb-6 flex flex-col gap-4 rounded-xl border bg-brand p-5 text-white sm:flex-row sm:items-center">
      <img src="/shop-icon-192.png" alt="" className="size-14 shrink-0 rounded-2xl shadow-md" />
      <div className="min-w-0 flex-1">
        <p className="font-semibold">Put My Shop on this device</p>
        {state === 'apple' ? (
          <p className="mt-1 text-sm text-white/80">
            Tap <Share className="inline size-4 align-text-bottom" /> <b>Share</b>, then <SquarePlus className="inline size-4 align-text-bottom" /> <b>Add to Home Screen</b>{' '}
            (on a Mac: <b>File → Add to Dock</b>). It opens straight into the shop, full screen.
          </p>
        ) : state === 'manual' ? (
          <p className="mt-1 text-sm text-white/80">
            Open this page in <b>Chrome</b> or <b>Edge</b> and choose <b>Install</b> from the browser menu (or the <MonitorSmartphone className="inline size-4 align-text-bottom" /> icon in the address bar).
            If it is already installed, open it from your desktop, taskbar or home screen.
          </p>
        ) : (
          <p className="mt-1 text-sm text-white/80">An icon on your desktop, taskbar or home screen that opens straight into the shop, in its own window. Same account, always up to date.</p>
        )}
      </div>
      {state === 'prompt' && (
        <Button variant="secondary" className="shrink-0" onClick={install}>
          <Download /> Install app
        </Button>
      )}
    </div>
  )
}
