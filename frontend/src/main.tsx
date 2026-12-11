import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { Toaster } from 'sonner'
import App from './App'
import { ApiError } from './lib/api'
import { enableAgentApp, enableShopApp, listenForInstall } from './lib/installApp'
import './index.css'

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      refetchOnWindowFocus: false,
      retry: (count, err) => !(err instanceof ApiError && err.status < 500) && count < 2,
    },
  },
})

listenForInstall()
// The browser reads the app manifest when the page loads, so link it before React starts.
if (window.location.pathname.startsWith('/shop')) enableShopApp()
else if (window.location.pathname.startsWith('/agent')) enableAgentApp()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
      <Toaster richColors position="top-right" />
    </QueryClientProvider>
  </StrictMode>,
)
