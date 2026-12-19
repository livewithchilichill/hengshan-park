import React from 'react'
import ReactDOM from 'react-dom/client'
import '@lwcc/ui/tokens/md-sys-bridge.css'
import './styles.css'
import App from './App'
import { AuthProvider } from './components/AuthContext'
import './components/account.css'
import AppearanceRoot from './features/appearance/AppearanceRoot'
import { bootstrapPalettePreference } from './features/appearance/palette-preference'
import { applyAndroidLayoutViewport, applyStandaloneViewportFit } from './lib/android-viewport'
import { applyPageMetadata } from './lib/page-title'

applyAndroidLayoutViewport(document, navigator.userAgent, {
  cssWidth: window.innerWidth,
  cssHeight: window.innerHeight,
  devicePixelRatio: window.devicePixelRatio || 1,
})
applyStandaloneViewportFit(document, window.location.hostname)
applyPageMetadata(document, window.location.hostname)
bootstrapPalettePreference()

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <AuthProvider><AppearanceRoot><App /></AppearanceRoot></AuthProvider>
  </React.StrictMode>,
)
