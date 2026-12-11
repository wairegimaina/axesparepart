import { useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Download, FileSpreadsheet } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { toast } from 'sonner'
import { FileButton, PageHeader, useBusy } from '@/components/common'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { upload } from '@/lib/api'
import { downloadFile } from '@/lib/shop'

interface Result { created: number; updated: number; unchanged: number; dry_run: boolean; errors: { row: number; error: string }[] }

export default function ImportExport() {
  const qc = useQueryClient()
  const [busy, run] = useBusy()
  const [dryRun, setDryRun] = useState(true)
  const [result, setResult] = useState<Result | null>(null)
  return (
    <>
      <Link to="/shop/inventory" className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" /> Inventory</Link>
      <PageHeader title="Import / export" description="Load your stock from Excel, or download it, change prices or stock in Excel, and import it back." />
      <div className="grid gap-4 md:grid-cols-2">
        <section className="surface p-5">
          <p className="font-medium">Download</p>
          <p className="mt-1 text-sm text-muted-foreground">The export keeps each part's shop code, so importing it back updates the same parts.</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => downloadFile('/shop/items/export/', `shop-stock-${new Date().toISOString().slice(0, 10)}.xlsx`)}><Download /> Export stock</Button>
            <Button variant="ghost" onClick={() => downloadFile('/shop/items/import-template/', 'shop-stock-template.xlsx')}><Download /> Empty template</Button>
          </div>
        </section>
        <section className="surface p-5">
          <p className="font-medium">Upload</p>
          <p className="mt-1 text-sm text-muted-foreground">
            Rows are matched by shop code, then barcode, then brand + part number. Anything else becomes a new part.
            A changed quantity is saved in the stock history.
          </p>
          <label className="mt-3 flex items-center gap-2 text-sm">
            <Checkbox checked={dryRun} onCheckedChange={(v) => setDryRun(!!v)} /> Check the file first, without saving
          </label>
          <div className="mt-3">
            <FileButton accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" variant="default" busy={busy}
              label={dryRun ? 'Check file' : 'Import file'}
              onFile={(f) => run(async () => {
                try {
                  const r = await upload<Result>('/shop/items/import/', f, { dry_run: String(dryRun) })
                  setResult(r)
                  if (!r.dry_run) qc.invalidateQueries({ queryKey: ['shop'] })
                } catch (e) {
                  toast.error((e as Error).message)
                }
              })} />
          </div>
        </section>
      </div>
      {result && (
        <section className="mt-6 surface p-5">
          <h2 className="flex items-center gap-2 font-semibold"><FileSpreadsheet className="size-4" /> {result.dry_run ? 'Check result (nothing saved)' : 'Import done'}</h2>
          <p className="mt-2 text-sm">
            {result.dry_run ? 'Would add' : 'Added'} <b>{result.created}</b> new part{result.created === 1 ? '' : 's'}, {result.dry_run ? 'would update' : 'updated'} <b>{result.updated}</b>
            {result.unchanged > 0 && <>, {result.unchanged} unchanged</>}.
            {result.errors.length > 0 && <> <b className="text-destructive">{result.errors.length}</b> row{result.errors.length > 1 ? 's have' : ' has'} problems and {result.dry_run ? 'would be' : 'were'} skipped.</>}
          </p>
          {result.errors.length > 0 && (
            <ul className="mt-3 max-h-80 divide-y overflow-y-auto rounded-lg border text-sm">
              {result.errors.map((e) => <li key={e.row} className="flex gap-3 px-3 py-2"><span className="w-16 shrink-0 font-mono text-muted-foreground">Row {e.row}</span><span>{e.error}</span></li>)}
            </ul>
          )}
          {result.dry_run && result.created + result.updated > 0 && <p className="mt-3 text-sm text-muted-foreground">Untick "Check the file first" and upload again to save.</p>}
          {!result.dry_run && <Button className="mt-3" variant="outline" render={<Link to="/shop/inventory" />}>See inventory</Button>}
        </section>
      )}
    </>
  )
}
