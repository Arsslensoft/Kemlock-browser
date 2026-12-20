// Opens the extension's popup from the background, for a shortcut or a menu that needs the person (to unlock, to choose). Where the
// browser can't (no `action.openPopup`, or it refuses because no click is behind it), the popup opens as a tab about the tab it was
// asked for, which is how it is driven in the browser tests too.

/**
 * Shows the popup, or the popup page in a tab. With [returning], that page in a tab goes back to the page it was opened for and
 * closes once the vault is unlocked (the unlock a list on a page asked for: the person goes on where they were).
 */
export async function openPopup(tabId?: number, returning = false): Promise<void> {
  try {
    if (typeof chrome.action?.openPopup === 'function') {
      await chrome.action.openPopup()
      return
    }
  } catch {
    // Refused: the tab below
  }
  const query = tabId === undefined ? '' : `?tabId=${tabId}${returning ? '&back=1' : ''}`
  await chrome.tabs.create({ url: chrome.runtime.getURL(`src/popup/index.html${query}`) })
}
