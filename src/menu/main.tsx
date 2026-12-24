// The in-page menu, an extension page the content script shows in a frame the page can't read (design decision 4).
// It speaks only to the content script that opened it, over the port that script hands it (channel.ts),
// and to the background, which answers extension pages by their origin.
import '../shared/fonts.css'
import '../shared/tokens.css'
import './menu.css'
import { render } from 'preact'
import { startTheme } from '../shared/theme'
import { App } from './App'
import { connect, parseHash } from './channel'
import { beginPassive } from './passive'
import { PasskeyApp } from './passkey-card'

// Light, dark or the system's, as the person chose in the popup's Settings
startTheme()

const hash = parseHash(location.hash)
// Opened any other way (a page framing it, someone visiting it): nothing is shown, nothing fills
if (hash !== null) {
  void connect(hash.nonce).then(({ channel, init }) => {
    const root = document.getElementById('app')!
    // Opened by the page's field being selected, by a page's passkey request, or to ask about a login the page just sent: nothing
    // in it takes the focus until the person moves in
    if (init.auto === true || init.mode === 'passkey' || init.mode === 'save') beginPassive()
    // The passkey card is its own screen (docs/plans/add-passkeys.md); the menu and the save prompt are App's
    if (init.mode === 'passkey') render(<PasskeyApp channel={channel} init={init} />, root)
    else render(<App channel={channel} init={init} />, root)
  })
}
