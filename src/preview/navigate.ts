// The one place the preview tab sends its own tab elsewhere, so that a test can stand in for the browser's navigation.

/** Shows [url] (a blob address of this extension) in this tab in place of the page, as the browser's own viewer does for a PDF. */
export function showHere(url: string): void {
  location.replace(url)
}
