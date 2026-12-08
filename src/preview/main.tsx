// The preview tab: a file of an item decrypted for reading, in a page of the extension that holds it only while it is open. A tab of its
// own, since the popup closes when the person clicks away and a PDF needs a tab for the browser's viewer.
import '../shared/fonts.css'
import '../shared/tokens.css'
import '../shared/ui/ui.css'
import './preview.css'
import { render } from 'preact'
import { ToastProvider } from '../shared/ui/components'
import { PreviewTab } from './app'

try {
  document.documentElement.lang = chrome.i18n.getUILanguage()
} catch {
  // The page keeps the language its HTML says.
}

render(
  <ToastProvider>
    <PreviewTab />
  </ToastProvider>,
  document.getElementById('app')!,
)
