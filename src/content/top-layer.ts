// Keeping a host of ours above the dialog or popover it is in. The top layer draws its elements in the order they were added to
// it, so a page that closes and opens that container again puts it over the host, where it can paint what takes no pointer.

/** Shows [host] again, so that it is last on the top layer. */
export function raise(host: HTMLElement): void {
  if (typeof host.showPopover !== 'function' || typeof host.hidePopover !== 'function') return
  try {
    host.hidePopover()
  } catch {
    // Not open: showing it is enough
  }
  try {
    host.showPopover()
  } catch {
    // Not shown as a popover: the z-index still puts it in front
  }
}

/**
 * Raises [host] each time [container] is opened again, after the page's script is done and before the page is drawn. Returns a
 * function that stops.
 */
export function stayAbove(container: Element, host: HTMLElement): () => void {
  const later = () => queueMicrotask(() => host.isConnected && raise(host))
  const watcher = new MutationObserver(later)
  watcher.observe(container, { attributes: true, attributeFilter: ['open'] })
  container.addEventListener('beforetoggle', later)
  container.addEventListener('toggle', later)
  return () => {
    watcher.disconnect()
    container.removeEventListener('beforetoggle', later)
    container.removeEventListener('toggle', later)
  }
}
