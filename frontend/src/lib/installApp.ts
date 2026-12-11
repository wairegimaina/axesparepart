import { useEffect, useState, useSyncExternalStore } from 'react'

/**
 * "My Shop" as an installable web app (PWA): an icon on the desktop, taskbar or home screen
 * that opens /shop in its own window. It is the same website, so every update is live at once.
 *
 * The manifest is only linked while a /shop page is open, so installing from the shop gives
 * the shop app and the public store stays a normal website.
 */

interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

let deferred: InstallPromptEvent | null = null
let installed = false
const listeners = new Set<() => void>()
const notify = () => listeners.forEach((l) => l())

/** Call once at startup: Chrome/Edge fire this early, before the shop page may be on screen. */
export function listenForInstall() {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault()
    deferred = e as InstallPromptEvent
    notify()
  })
  window.addEventListener('appinstalled', () => {
    deferred = null
    installed = true
    notify()
  })
}

function setHead(selector: string, create: () => HTMLElement) {
  if (!document.head.querySelector(selector)) document.head.appendChild(create())
}

const APPS = {
  shop: { manifest: '/shop.webmanifest', title: 'My Shop', sw: '/shop-sw.js', scope: '/shop' },
  agent: { manifest: '/agent.webmanifest', title: 'Axe Agent', sw: '/agent-sw.js', scope: '/agent' },
}

/** Link an app's manifest and iPhone/iPad app tags, and register its service worker. */
function enableApp(kind: keyof typeof APPS) {
  const app = APPS[kind]
  setHead('link[rel="manifest"]', () => Object.assign(document.createElement('link'), { rel: 'manifest', href: app.manifest }))
  setHead('meta[name="apple-mobile-web-app-capable"]', () => Object.assign(document.createElement('meta'), { name: 'apple-mobile-web-app-capable', content: 'yes' }))
  setHead('meta[name="mobile-web-app-capable"]', () => Object.assign(document.createElement('meta'), { name: 'mobile-web-app-capable', content: 'yes' }))
  setHead('meta[name="apple-mobile-web-app-title"]', () => Object.assign(document.createElement('meta'), { name: 'apple-mobile-web-app-title', content: app.title }))
  setHead('meta[name="apple-mobile-web-app-status-bar-style"]', () => Object.assign(document.createElement('meta'), { name: 'apple-mobile-web-app-status-bar-style', content: 'black-translucent' }))
  const touchIcon = document.head.querySelector<HTMLLinkElement>('link[rel="apple-touch-icon"]')
  if (touchIcon) touchIcon.href = '/shop-icon-192.png'
  if ('serviceWorker' in navigator && import.meta.env.PROD) {
    navigator.serviceWorker.register(app.sw, { scope: app.scope }).catch(() => {})
  }
}

export const enableShopApp = () => enableApp('shop')

/** The agent app must open with no signal: save every app file this page has loaded. */
export function enableAgentApp() {
  enableApp('agent')
  if (!('serviceWorker' in navigator) || !import.meta.env.PROD) return
  const send = () => navigator.serviceWorker.ready.then((reg) => {
    const urls = performance.getEntriesByType('resource').map((e) => e.name)
      .filter((u) => u.startsWith(location.origin + '/assets/'))
    reg.active?.postMessage({ type: 'cache', urls })
  })
  void send()
  window.setTimeout(() => void send(), 8000)
}

export function disableShopApp() {
  for (const sel of ['link[rel="manifest"]', 'meta[name="apple-mobile-web-app-capable"]', 'meta[name="mobile-web-app-capable"]',
    'meta[name="apple-mobile-web-app-title"]', 'meta[name="apple-mobile-web-app-status-bar-style"]']) {
    document.head.querySelector(sel)?.remove()
  }
  const touchIcon = document.head.querySelector<HTMLLinkElement>('link[rel="apple-touch-icon"]')
  if (touchIcon) touchIcon.href = '/apple-touch-icon.png'
}

export function useShopApp() {
  useEffect(() => {
    enableShopApp()
    const title = document.title
    document.title = 'My Shop · Axe'
    return () => {
      disableShopApp()
      document.title = title
    }
  }, [])
}

export function useAgentApp() {
  useEffect(() => {
    enableAgentApp()
    const title = document.title
    document.title = 'Axe Agent'
    return () => {
      disableShopApp()
      document.title = title
    }
  }, [])
}

export const isRunningAsApp = () =>
  window.matchMedia('(display-mode: standalone)').matches
  || window.matchMedia('(display-mode: window-controls-overlay)').matches
  || (navigator as Navigator & { standalone?: boolean }).standalone === true

const isApple = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.userAgent.includes('Macintosh') && navigator.maxTouchPoints > 1)
const isSafari = () => /Safari/.test(navigator.userAgent) && !/Chrome|CriOS|Edg|FxiOS|OPR/.test(navigator.userAgent)

/**
 * - installed: running as the app already, or just installed
 * - prompt: the browser can install it with one click (Chrome, Edge, Android)
 * - apple: iPhone/iPad, or Safari on Mac: done from the Share menu
 * - manual: browser has no install (e.g. Firefox) or it's already installed but opened in a tab
 */
export type InstallState = 'installed' | 'prompt' | 'apple' | 'manual'

export function useInstallApp() {
  const snapshot = useSyncExternalStore(
    (cb) => { listeners.add(cb); return () => listeners.delete(cb) },
    () => `${!!deferred}:${installed}`,
  )
  const [standalone] = useState(isRunningAsApp)
  void snapshot
  const state: InstallState = standalone || installed ? 'installed'
    : deferred ? 'prompt'
    : isApple() || isSafari() ? 'apple'
    : 'manual'
  const install = async () => {
    if (!deferred) return false
    await deferred.prompt()
    const { outcome } = await deferred.userChoice
    deferred = null
    if (outcome === 'accepted') installed = true
    notify()
    return outcome === 'accepted'
  }
  return { state, install }
}
