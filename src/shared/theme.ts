// The look of the extension's pages: the system's, or light, or dark (docs/plans/add-browser-shell.md). The choice is not a secret, and
// the lock screen must wear it before the vault opens, so it is kept in plain `storage.local` under its own key. A page applies it at
// start (`startTheme`) and follows a change made in another page (the popup's Settings, the in-page menu in a tab).
//
// "System" is no attribute at all, so the tokens' own `prefers-color-scheme` rules apply; light and dark set `data-theme` on the root,
// which `tokens.css` answers with that palette whatever the system says.

export type Theme = 'system' | 'light' | 'dark'

export const themes: readonly Theme[] = ['system', 'light', 'dark']
export const themeKey = 'kemlock_theme'

export const isTheme = (value: unknown): value is Theme =>
  value === 'system' || value === 'light' || value === 'dark'

/** Puts [theme] on [root]: the palette it names, or the system's. */
export function applyTheme(theme: Theme, root: HTMLElement = document.documentElement): void {
  if (theme === 'system') delete root.dataset.theme
  else root.dataset.theme = theme
}

/** The theme kept in the browser, `system` when there is none or it can't be read. */
export async function readTheme(): Promise<Theme> {
  try {
    const stored = (await chrome.storage.local.get(themeKey))[themeKey] as unknown
    return isTheme(stored) ? stored : 'system'
  } catch {
    return 'system'
  }
}

/** Keeps [theme] for every page, and puts it on this one. */
export async function saveTheme(theme: Theme): Promise<void> {
  applyTheme(theme)
  await chrome.storage.local.set({ [themeKey]: theme })
}

/**
 * Applies the kept theme to this page and keeps it in step with the one other pages choose. Never fails: a page that can't read
 * storage keeps the system's look.
 */
export function startTheme(root: HTMLElement = document.documentElement): void {
  void readTheme().then((theme) => applyTheme(theme, root))
  try {
    chrome.storage.onChanged?.addListener((changes, area) => {
      const change = changes[themeKey]
      if (area !== 'local' || change === undefined) return
      applyTheme(isTheme(change.newValue) ? change.newValue : 'system', root)
    })
  } catch {
    // A page with no change events: the theme is read at start only
  }
}
