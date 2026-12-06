import './assets/main.css'

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import StandaloneHome from './StandaloneHome'

const root = createRoot(document.getElementById('root'))

if (window.api) {
  import('./App').then(({ default: App }) => {
    root.render(
      <StrictMode>
        <App />
      </StrictMode>
    )
  })
} else {
  if (import.meta.env.PROD && 'serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./service-worker.js').catch((error) => {
        console.warn('Hrishikesh offline support could not be enabled:', error)
      })
    })
  }

  root.render(
    <StrictMode>
      <StandaloneHome />
    </StrictMode>
  )
}
