import { useQuery } from '@tanstack/react-query'
import { Printer } from 'lucide-react'
import { useEffect } from 'react'
import { useParams } from 'react-router-dom'
import { Loading } from '@/components/common'
import { A4Document, printA4 } from '@/components/shop/DocPaper'
import { Button } from '@/components/ui/button'
import { get } from '@/lib/api'
import type { ShopDoc } from '@/lib/shop'

/** The customer's copy of an invoice, quotation or receipt, opened from the WhatsApp link. */
export default function SharedDoc() {
  const { token } = useParams()
  const doc = useQuery({ queryKey: ['shared-doc', token], queryFn: () => get<ShopDoc>(`/shop/public/${token}/`), retry: false })
  useEffect(() => {
    if (doc.data) document.title = `${doc.data.title} ${doc.data.number} · ${doc.data.shop.name}`
  }, [doc.data])
  if (doc.isLoading) return <Loading />
  if (!doc.data) return <div className="grid min-h-svh place-items-center p-6 text-center"><p>This link isn't valid. Ask the shop to send it again.</p></div>
  return (
    <div className="min-h-svh bg-muted/40 px-3 py-6">
      <div className="mx-auto max-w-3xl">
        <div className="mb-3 flex justify-end">
          <Button onClick={() => printA4(doc.data!)}><Printer /> Print / save as PDF</Button>
        </div>
        <div className="overflow-x-auto rounded-xl bg-white p-5 shadow-sm sm:p-8"><A4Document doc={doc.data} /></div>
      </div>
    </div>
  )
}
