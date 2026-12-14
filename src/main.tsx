import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/bricolage-grotesque'
import '@fontsource-variable/inter'
import { App } from './App'
import { AuthGate } from './auth/AuthGate'
import './styles.css'
import { startUpdates } from './update'

startUpdates()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AuthGate>{(account) => <App key={account.user?.id ?? 'guest'} account={account} />}</AuthGate>
  </StrictMode>,
)
