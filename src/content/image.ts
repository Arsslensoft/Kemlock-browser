// The picture of an image on the page, for "Add code to Klavidor" (src/background/image-code.ts): the background asks the frame the image
// is in when it can't fetch the address itself (a `blob:` address, an SVG, a site it has no access to). The script runs as the page
// does, so it can read what the page can: a same-origin or `blob:` address is fetched, anything else drawn on a canvas, which refuses
// (taints) a picture of another site served without CORS; then nothing is given, and the background tries the screen.

/** The longest picture given, as the characters of its data URL; as `longestImage` in the background. */
export const longestImage = 12 * 1024 * 1024

/** The side an SVG, which has no pixels of its own, is drawn at when it names none. */
const svgSide = 768

const isSvg = (type: string, address: string): boolean =>
  type.includes('svg') || /\.svg(?:[?#]|$)/i.test(address) || /^data:image\/svg/i.test(address)

/** The `<img>` of [root] (open shadow roots too) whose address is [src], as the page wrote it or resolved. */
export function findImage(root: Document | ShadowRoot, src: string): HTMLImageElement | null {
  for (const element of Array.from(root.querySelectorAll('*'))) {
    if (element instanceof HTMLImageElement && (element.currentSrc === src || element.src === src))
      return element
    if (element.shadowRoot) {
      const inside = findImage(element.shadowRoot, src)
      if (inside !== null) return inside
    }
  }
  return null
}

/** [blob] as a data URL (its own type, base64); null when it is longer than the limit or can't be read. */
async function readAsDataUrl(blob: Blob): Promise<string | null> {
  if (Math.ceil(blob.size / 3) * 4 > longestImage) return null
  try {
    const bytes = new Uint8Array(await blob.arrayBuffer())
    let binary = ''
    for (let at = 0; at < bytes.length; at += 0x8000)
      binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000))
    return `data:${blob.type};base64,${btoa(binary)}`
  } catch {
    return null
  }
}

/** [element] drawn on a white canvas as a PNG data URL; null when the canvas is tainted or the picture isn't loaded. */
function draw(
  doc: Document,
  element: CanvasImageSource,
  width: number,
  height: number,
): string | null {
  if (width < 1 || height < 1) return null
  try {
    const canvas = doc.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d')
    if (context === null) return null
    // An SVG or a PNG with no background is drawn dark on dark otherwise
    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, width, height)
    context.drawImage(element, 0, 0, width, height)
    const url = canvas.toDataURL('image/png')
    return url.length <= longestImage ? url : null
  } catch {
    return null
  }
}

/** Loads [address] as an image the canvas may draw, or null. */
function load(doc: Document, address: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const image = doc.createElement('img')
    image.onload = () => resolve(image)
    image.onerror = () => resolve(null)
    image.src = address
  })
}

/**
 * The picture at [src] as a data URL, by the ways the page itself has: its bytes when it can fetch them (a bitmap is given as it is,
 * an SVG drawn), else the `<img>` on the page drawn on a canvas. Null when none works or the picture is too long.
 */
export async function imageDataUrl(doc: Document, src: string): Promise<string | null> {
  if (src === '' || src.length > 8192) return null
  try {
    const response = await fetch(src)
    if (response.ok) {
      const blob = await response.blob()
      const type = blob.type.toLowerCase()
      if (type.startsWith('image/') && !isSvg(type, src)) {
        const url = await readAsDataUrl(blob)
        return url !== null && url.length <= longestImage ? url : null
      }
      if (isSvg(type, src)) {
        const url = await readAsDataUrl(blob)
        const image = url === null ? null : await load(doc, url)
        if (image !== null) {
          const width = image.naturalWidth > 0 ? Math.max(image.naturalWidth, 512) : svgSide
          const height = image.naturalHeight > 0 ? Math.max(image.naturalHeight, 512) : svgSide
          return draw(doc, image, Math.min(width, 1600), Math.min(height, 1600))
        }
      }
    }
  } catch {
    // Not fetchable from the page: it is drawn below
  }
  const element = findImage(doc, src)
  if (element === null || !element.complete || element.naturalWidth === 0) return null
  return draw(doc, element, element.naturalWidth, element.naturalHeight)
}
