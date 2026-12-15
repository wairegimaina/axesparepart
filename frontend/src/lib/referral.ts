/** A field agent's referral code, kept for 30 days after a customer opens their link (/?ref=CODE). */
const KEY = 'axe-agent-ref'
const DAYS = 30

export function rememberRef(code: string | null) {
  const c = (code ?? '').replace(/[\s-]/g, '').toUpperCase()
  if (!/^[A-Z0-9]{3,20}$/.test(c)) return
  try { localStorage.setItem(KEY, JSON.stringify({ code: c, at: Date.now() })) } catch { /* private mode */ }
}

export function storedRef(): string {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null') as { code: string; at: number } | null
    if (v && Date.now() - v.at < DAYS * 86400_000) return v.code
  } catch { /* ignore */ }
  return ''
}

export function shareLink(code: string) {
  return `${window.location.origin}/?ref=${encodeURIComponent(code)}`
}
