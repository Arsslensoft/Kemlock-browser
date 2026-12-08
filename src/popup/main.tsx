// The toolbar popup (design decision 3), and the same app in a tab and in the side panel (tab.html, panel.html).
import '../shared/fonts.css'
import '../shared/tokens.css'
import '../shared/ui/ui.css'
import './popup.css'
import './tools/tools.css'
import './shell.css'
import { render } from 'preact'
import { startTheme } from '../shared/theme'
import { ToastProvider } from '../shared/ui/components'
import { App } from './app'
import { surface } from './surface'

// Light, dark or the system's, as the person chose (Settings)
startTheme()

// A tab and the side panel take the window; the popup keeps its own size (shell.css)
document.documentElement.dataset.surface = surface()

try {
  document.documentElement.lang = chrome.i18n.getUILanguage()
} catch {
  // The page keeps the language its HTML says.
}

render(
  <ToastProvider>
    <App />
  </ToastProvider>,
  document.getElementById('app')!,
)
