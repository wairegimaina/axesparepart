import { useEffect, useSyncExternalStore } from 'react'
import { ApiError, get, post } from '@/lib/api'
import type { Me } from '@/lib/types'
import type { PaymentMethod } from '@/lib/shop'

/**
 * The field agent's app works without a signal. Everything it needs (who they are, the stock
 * they carry, prices, today's sales) is kept on the phone. New sales are saved on the phone
 * first and sent to the shop when there's a connection; each has its own id, so a sale sent
 * twice after a weak signal is saved once.
 */

export interface LoadLine {
  item_id: number
  name: string
  brand: string
  part_number: string
  codes: string[]
  unit_price: string
  quantity_out: number
  sold: number
  agent_returned: number | null
}

export interface AgentSale {
  client_ref: string
  id?: number
  number?: string
  token: string
  total: string
  discount: string
  sold_at: string
  customer_name: string
  customer_phone: string
  status?: string
  method: PaymentMethod | string
  lines: { item_id: number; name: string; quantity: number; unit_price: string }[]
}

export interface AgentToday {
  agent: { id: number; name: string; commission_rate: string; can_discount: boolean; max_discount_percent: string; commission_owed: string }
  shop: { name: string; phone: string; address: string; payment_details: string; receipt_footer: string }
  load: null | { id: number; number: string; status: 'out' | 'submitted'; issued_at: string; lines: LoadLine[] }
  sales: AgentSale[]
  history: { number: string; closed_at: string; sales_total: string; commission: string; flagged: boolean }[]
  fetched_at: string
}

/** A sale made on this phone. `pending` until the shop has it; `rejected` if the shop refused it. */
export interface LocalSale extends AgentSale {
  state: 'pending' | 'synced' | 'rejected'
  error?: string
  local_no: number
  load_id: number
  payment: { method: string; amount: string; reference: string; tendered?: string }
}

interface State {
  me: Me | null
  today: AgentToday | null
  local: LocalSale[]
  online: boolean
  syncing: boolean
  signedOut: boolean
  lastError: string
}

const KEY = 'axe-agent-v1'
let state: State = load()
const subs = new Set<() => void>()

function load(): State {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null')
    if (saved) return { ...saved, online: navigator.onLine, syncing: false, signedOut: false, lastError: '' }
  } catch { /* ignore broken storage */ }
  return { me: null, today: null, local: [], online: navigator.onLine, syncing: false, signedOut: false, lastError: '' }
}

function set(patch: Partial<State>) {
  state = { ...state, ...patch }
  const { me, today, local } = state
  try { localStorage.setItem(KEY, JSON.stringify({ me, today, local })) } catch { /* storage full: keep in memory */ }
  subs.forEach((f) => f())
}

export const agentStore = {
  get: () => state,
  subscribe(f: () => void) { subs.add(f); return () => { subs.delete(f) } },
}

export function useAgentStore() {
  return useSyncExternalStore(agentStore.subscribe, agentStore.get)
}

/** Remember who's signed in (for opening the app with no signal). A different person clears the phone's data. */
export function rememberMe(me: Me) {
  if (state.me && state.me.id !== me.id) {
    const unsent = state.local.filter((s) => s.state === 'pending').length
    if (unsent) return false
    set({ me, today: null, local: [], signedOut: false })
  } else set({ me, signedOut: false })
  return true
}

export function forgetPhoneData() {
  set({ me: null, today: null, local: [] })
}

const randomId = (bytes: number) => {
  const a = crypto.getRandomValues(new Uint8Array(bytes))
  return btoa(String.fromCharCode(...a)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
const newRef = () => (crypto.randomUUID ? crypto.randomUUID() : `${randomId(12)}`.replace(/_/g, 'x'))

/** Stock left of each part: what went out, less what the shop knows was sold, less sales still on this phone. */
export function stockLeft(s: State = state): Record<number, number> {
  const left: Record<number, number> = {}
  const load = s.today?.load
  if (!load) return left
  for (const ln of load.lines) left[ln.item_id] = ln.quantity_out - ln.sold
  for (const sale of s.local) {
    if (sale.state !== 'pending' || sale.load_id !== load.id) continue
    for (const l of sale.lines) left[l.item_id] = (left[l.item_id] ?? 0) - l.quantity
  }
  return left
}

/** Today's sales: the shop's list plus this phone's unsent or refused ones, newest first. */
export function todaysSales(s: State = state): (AgentSale & { state: LocalSale['state']; error?: string; local_no?: number })[] {
  const load = s.today?.load
  if (!load) return []
  const server = s.today!.sales.map((x) => {
    const mine = s.local.find((l) => l.client_ref === x.client_ref)
    return { ...x, state: 'synced' as const, local_no: mine?.local_no }
  })
  const known = new Set(server.map((x) => x.client_ref))
  const extra = s.local.filter((l) => l.load_id === load.id && !known.has(l.client_ref) && l.state !== 'synced')
  return [...extra, ...server].sort((a, b) => b.sold_at.localeCompare(a.sold_at))
}

export function recordSale(input: Omit<LocalSale, 'client_ref' | 'token' | 'state' | 'local_no' | 'load_id' | 'sold_at'>): LocalSale {
  const load = state.today!.load!
  const sale: LocalSale = {
    ...input, client_ref: newRef(), token: randomId(16), state: 'pending', load_id: load.id, sold_at: new Date().toISOString(),
    local_no: Math.max(0, ...state.local.filter((l) => l.load_id === load.id).map((l) => l.local_no)) + 1,
  }
  set({ local: [...state.local, sale] })
  void sync()
  return sale
}

export function dismissRejected(ref: string) {
  set({ local: state.local.filter((l) => l.client_ref !== ref) })
}

let running: Promise<void> | null = null

/** Send unsent sales (oldest first), then fetch the latest from the shop. Safe to call any time. */
export function sync(): Promise<void> {
  running ??= (async () => {
    set({ syncing: true, lastError: '' })
    try {
      for (const sale of state.local.filter((l) => l.state === 'pending')) {
        try {
          const saved = await post<AgentSale>('/shop/agent/sales/', {
            client_ref: sale.client_ref, token: sale.token, sold_at: sale.sold_at, customer_name: sale.customer_name,
            customer_phone: sale.customer_phone, discount: sale.discount, payment: sale.payment,
            lines: sale.lines.map((l) => ({ item_id: l.item_id, quantity: l.quantity, unit_price: l.unit_price })),
          })
          set({ local: state.local.map((l) => (l.client_ref === sale.client_ref ? { ...l, ...saved, state: 'synced' } : l)) })
        } catch (e) {
          if (e instanceof ApiError && (e.status === 401 || e.status === 403)) { set({ signedOut: true }); return }
          if (e instanceof ApiError && e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429) {
            set({ local: state.local.map((l) => (l.client_ref === sale.client_ref ? { ...l, state: 'rejected', error: e.message } : l)) })
            continue
          }
          throw e // no signal / server trouble: try again later
        }
      }
      const today = await get<AgentToday>('/shop/agent/today/')
      // Forget synced sales from loads that are finished.
      const keep = state.local.filter((l) => l.state !== 'synced' || l.load_id === today.load?.id)
      set({ today, local: keep, online: true })
    } catch (e) {
      if (e instanceof ApiError && (e.status === 401 || e.status === 403)) set({ signedOut: true })
      else set({ lastError: e instanceof ApiError ? e.message : 'No connection. Sales are saved on this phone.' })
    } finally {
      set({ syncing: false })
      running = null
    }
  })()
  return running
}

/** Keep the online flag right and sync when the signal comes back, and every minute. */
export function useAgentSync() {
  useEffect(() => {
    const on = () => { set({ online: true }); void sync() }
    const off = () => set({ online: false })
    window.addEventListener('online', on)
    window.addEventListener('offline', off)
    const t = window.setInterval(() => { if (navigator.onLine) void sync() }, 60_000)
    const vis = () => { if (document.visibilityState === 'visible' && navigator.onLine) void sync() }
    document.addEventListener('visibilitychange', vis)
    void sync()
    return () => {
      window.removeEventListener('online', on)
      window.removeEventListener('offline', off)
      document.removeEventListener('visibilitychange', vis)
      window.clearInterval(t)
    }
  }, [])
}

export async function finishDay(returns: Record<number, number>, cash: string, note: string) {
  await sync()
  if (state.local.some((l) => l.state === 'pending')) throw new Error("Some sales haven't reached the shop yet. Get a signal and try again.")
  await post('/shop/agent/finish/', { returns, cash, note })
  await sync()
}

export function shareText(sale: AgentSale & { local_no?: number }, s: AgentToday, origin = window.location.origin) {
  const ref = sale.number ?? `${s.load?.number ?? ''}-${sale.local_no ?? ''}`
  const lines = sale.lines.map((l) => `${l.quantity} × ${l.name} @ ${Number(l.unit_price).toLocaleString()}`).join('\n')
  return [
    `Receipt ${ref} from ${s.shop.name}`,
    lines,
    Number(sale.discount) ? `Discount: Ksh ${Number(sale.discount).toLocaleString()}` : '',
    `Total paid: Ksh ${Number(sale.total).toLocaleString()} (${sale.method === 'mpesa' ? 'M-Pesa' : sale.method === 'bank' ? 'Bank' : 'Cash'})`,
    `Served by ${s.agent.name}`,
    `${origin}/d/${sale.token}`,
    s.shop.receipt_footer || 'Thank you for your business.',
  ].filter(Boolean).join('\n')
}
