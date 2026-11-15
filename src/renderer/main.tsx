import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import type { Api } from '../shared/types'
import { App } from './App'
import './styles.css'

declare global {
  interface Window {
    cabin: Api
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
