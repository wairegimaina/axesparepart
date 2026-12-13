import { useQueryClient } from '@tanstack/react-query'
import { Printer } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { Field, Loading, NativeSelect, PageHeader, useBusy } from '@/components/common'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { CodeInput } from '@/components/shop/CodeInput'
import { Textarea } from '@/components/ui/textarea'
import { ApiError, patch } from '@/lib/api'
import { printLabels } from '@/lib/print'
import { useShopSettings, type ShopSettings } from '@/lib/shop'

export default function ShopSettingsPage() {
  const settings = useShopSettings()
  if (!settings.data) return <Loading />
  return <SettingsForm initial={settings.data} />
}

function SettingsForm({ initial }: { initial: ShopSettings }) {
  const qc = useQueryClient()
  const [s, setS] = useState(initial)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [busy, run] = useBusy()
  const up = <K extends keyof ShopSettings>(k: K, v: ShopSettings[K]) => setS((p) => ({ ...p, [k]: v }))
  const save = () => run(async () => {
    setErrors({})
    try {
      const saved = await patch<ShopSettings>('/shop/settings/', s)
      qc.setQueryData(['shop', 'settings'], saved)
      toast.success('Saved')
    } catch (e) {
      if (e instanceof ApiError) setErrors(e.fields)
      toast.error((e as Error).message)
    }
  })
  return (
    <>
      <PageHeader title="Shop settings" description="Your shop's details for receipts and invoices, the printer, agent commission and mechanic loyalty points." />
      <form className="grid max-w-3xl gap-6" onSubmit={(e) => { e.preventDefault(); save() }}>
        <section className="grid gap-4 surface p-5">
          <h2 className="font-semibold">Shop details</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Shop name" htmlFor="ss-name" error={errors.name}><Input id="ss-name" value={s.name} onChange={(e) => up('name', e.target.value)} /></Field>
            <Field label="Phone" htmlFor="ss-phone" error={errors.phone}><Input id="ss-phone" value={s.phone} onChange={(e) => up('phone', e.target.value)} /></Field>
            <Field label="Email" htmlFor="ss-email" error={errors.email}><Input id="ss-email" type="email" value={s.email} onChange={(e) => up('email', e.target.value)} /></Field>
            <Field label="KRA PIN" htmlFor="ss-pin" error={errors.kra_pin} hint="Printed on invoices if set."><CodeInput id="ss-pin" value={s.kra_pin} onChange={(v) => up('kra_pin', v)} /></Field>
          </div>
          <Field label="Address" htmlFor="ss-addr" error={errors.address}><Input id="ss-addr" value={s.address} onChange={(e) => up('address', e.target.value)} placeholder="Street, building, town" /></Field>
        </section>

        <section className="grid gap-4 surface p-5">
          <h2 className="font-semibold">Printer (Xprinter)</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Receipt paper width" htmlFor="ss-width">
              <NativeSelect id="ss-width" value={s.receipt_width} onChange={(e) => up('receipt_width', Number(e.target.value) as 58 | 80)}>
                <option value={80}>80 mm (XP-80, XP-Q80…)</option>
                <option value={58}>58 mm (XP-58…)</option>
              </NativeSelect>
            </Field>
            <Field label="Part labels" htmlFor="ss-label">
              <NativeSelect id="ss-label" value={s.label_size} onChange={(e) => up('label_size', e.target.value as ShopSettings['label_size'])}>
                <option value="roll">On the receipt roll</option>
                <option value="40x30">Stickers 40 × 30 mm</option>
                <option value="50x30">Stickers 50 × 30 mm</option>
                <option value="50x25">Stickers 50 × 25 mm</option>
                <option value="60x40">Stickers 60 × 40 mm</option>
              </NativeSelect>
            </Field>
          </div>
          <label className="flex items-center gap-2 text-sm"><Checkbox checked={s.label_show_price} onCheckedChange={(v) => up('label_show_price', !!v)} /> Print the price on labels</label>
          <div className="flex flex-wrap items-center gap-3">
            <Button type="button" variant="outline" onClick={() => printLabels([{ part: { name: 'Test label: brake shoe (rear)', brand: 'TVS', part_number: 'N9110160', selling_price: '550', scan_code: 'AX00000', location: 'A3' }, copies: 1 }], s)}>
              <Printer /> Print a test label
            </Button>
            <span className="text-xs text-muted-foreground">Uses the choices above, even before saving.</span>
          </div>
          <details className="rounded-lg bg-muted/50 p-3 text-sm">
            <summary className="cursor-pointer font-medium">Setting up the Xprinter</summary>
            <ol className="mt-2 grid list-decimal gap-1.5 pl-5 text-muted-foreground">
              <li>Install the Xprinter driver on the computer (from the CD or xprintertech.com) and print a test page from the computer's printer settings.</li>
              <li>In the print window choose the Xprinter, set <b>Margins: None</b>, <b>Scale: 100%</b> (or "Actual size") and turn <b>Headers and footers</b> off. Browsers remember this.</li>
              <li>Receipt roll: choose the paper size that matches the roll (e.g. "80mm × 297mm" or "72mm × Receipt"). Sticker labels: choose the sticker size, or the same size as above.</li>
              <li>Phones and tablets: use a Bluetooth or Wi-Fi Xprinter added to the device's printers (Android: Settings → Printing; iPhone: AirPrint models).</li>
              <li>One-click printing on the shop computer: start Chrome with <code className="rounded bg-background px-1">--kiosk-printing</code> to skip the print window.</li>
            </ol>
          </details>
        </section>

        <section className="grid gap-4 surface p-5">
          <h2 className="font-semibold">Invoices, quotations and receipts</h2>
          <Field label="How to pay (printed on invoices and quotations)" htmlFor="ss-pay" error={errors.payment_details}
            hint="e.g. M-Pesa Paybill 123456, Account: your name. Bank: KCB, A/C 1234567890.">
            <Textarea id="ss-pay" rows={3} value={s.payment_details} onChange={(e) => up('payment_details', e.target.value)} />
          </Field>
          <Field label="Line at the bottom of receipts" htmlFor="ss-footer" error={errors.receipt_footer}>
            <Input id="ss-footer" value={s.receipt_footer} onChange={(e) => up('receipt_footer', e.target.value)} />
          </Field>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Quotations valid for (days)" htmlFor="ss-qdays" error={errors.quote_valid_days}>
              <Input id="ss-qdays" type="number" min="1" value={s.quote_valid_days} onChange={(e) => up('quote_valid_days', Number(e.target.value))} />
            </Field>
            <Field label="VAT rate (%)" htmlFor="ss-vat" error={errors.vat_rate}>
              <Input id="ss-vat" type="number" min="0" step="any" value={s.vat_rate} disabled={!s.vat_enabled} onChange={(e) => up('vat_rate', e.target.value)} />
            </Field>
          </div>
          <label className="flex items-center gap-2 text-sm"><Checkbox checked={s.vat_enabled} onCheckedChange={(v) => up('vat_enabled', !!v)} /> Prices include VAT (VAT-registered). Documents show the VAT part.</label>
        </section>

        <section className="grid gap-4 surface p-5">
          <h2 className="font-semibold">Commission and mechanic loyalty</h2>
          <Field label="Field agent commission (%)" htmlFor="ss-agent" error={errors.agent_commission_percent}
            hint={`Agents earn this share of what they sell: KES 10,000 of sales earns KES ${(100 * Number(s.agent_commission_percent || 0)).toLocaleString(undefined, { maximumFractionDigits: 2 })}. One agent can have their own % (Field agents → Edit).`}>
            <Input id="ss-agent" type="number" min="0" max="100" step="0.05" className="w-32" value={s.agent_commission_percent} onChange={(e) => up('agent_commission_percent', e.target.value)} />
          </Field>
          <label className="flex items-center gap-2 text-sm"><Checkbox checked={s.loyalty_enabled} onCheckedChange={(v) => up('loyalty_enabled', !!v)} /> Mechanics earn loyalty points on the sales they bring</label>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="KES of sale for 1 point" htmlFor="ss-spend" error={errors.loyalty_spend_per_point}>
              <Input id="ss-spend" type="number" min="1" step="any" disabled={!s.loyalty_enabled} value={s.loyalty_spend_per_point} onChange={(e) => up('loyalty_spend_per_point', e.target.value)} />
            </Field>
            <Field label="1 point is worth (KES)" htmlFor="ss-value" error={errors.loyalty_point_value}>
              <Input id="ss-value" type="number" min="0" step="any" disabled={!s.loyalty_enabled} value={s.loyalty_point_value} onChange={(e) => up('loyalty_point_value', e.target.value)} />
            </Field>
            <Field label="Fewest points to cash out" htmlFor="ss-min" error={errors.loyalty_min_redeem}>
              <Input id="ss-min" type="number" min="0" disabled={!s.loyalty_enabled} value={s.loyalty_min_redeem} onChange={(e) => up('loyalty_min_redeem', Number(e.target.value))} />
            </Field>
          </div>
          {s.loyalty_enabled && Number(s.loyalty_spend_per_point) > 0 && (
            <p className="rounded-lg bg-muted/60 px-3 py-2 text-sm">
              A KES 10,000 sale earns the mechanic <b>{Math.floor(10000 / Number(s.loyalty_spend_per_point))} points</b>, worth{' '}
              <b>KES {(Math.floor(10000 / Number(s.loyalty_spend_per_point)) * Number(s.loyalty_point_value || 0)).toLocaleString(undefined, { maximumFractionDigits: 2 })}</b>
              {' '}({((Number(s.loyalty_point_value || 0) / Number(s.loyalty_spend_per_point)) * 100).toFixed(2)}% back).
            </p>
          )}
        </section>

        <section className="grid gap-4 surface p-5">
          <h2 className="font-semibold">Stock</h2>
          <Field label="Default low-stock warning level" htmlFor="ss-reorder" hint="Used for new parts that don't set their own." error={errors.default_reorder_level}>
            <Input id="ss-reorder" type="number" min="0" className="w-32" value={s.default_reorder_level} onChange={(e) => up('default_reorder_level', Number(e.target.value))} />
          </Field>
        </section>
        <div><Button type="submit" disabled={busy}>Save settings</Button></div>
      </form>
    </>
  )
}
