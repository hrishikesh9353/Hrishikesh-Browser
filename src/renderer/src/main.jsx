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
      const hadController = Boolean(navigator.serviceWorker.controller)
      navigator.serviceWorker
        .register('./service-worker.js')
        .then((registration) => {
          const announceUpdate = () => {
            if (hadController) window.dispatchEvent(new Event('hrx-update-ready'))
          }

          if (registration.waiting && hadController) announceUpdate()

          registration.addEventListener('updatefound', () => {
            const installing = registration.installing
            installing?.addEventListener('statechange', () => {
              if (installing.state === 'installed') announceUpdate()
            })
          })

          void registration.update().catch(() => {})
        })
        .catch((error) => {
          console.warn('Hrishikesh offline support could not be enabled:', error)
        })

      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (window.hrxApplyAvailableUpdate) window.location.reload()
      })
    })
  }

  root.render(
    <StrictMode>
      <StandaloneHome />
    </StrictMode>
  )
}
