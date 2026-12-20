// @vitest-environment jsdom
import { h, render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, describe, expect, it } from 'vitest'
import { Tabs, type TabItem } from './components'

afterEach(() => {
  document.body.replaceChildren()
})

async function mount(tabs: TabItem[], compact?: boolean, selected = 'a'): Promise<HTMLElement> {
  const root = document.createElement('div')
  document.body.append(root)
  await act(() => {
    render(h(Tabs, { tabs, selected, label: 'Lists', onSelect: () => undefined, compact }), root)
  })
  return root
}

const tabs = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>('[role="tab"]')]

describe('a strip of tabs with an icon each', () => {
  const items: TabItem[] = [
    { id: 'a', label: 'Alpha', icon: 'timer', count: 3 },
    { id: 'b', label: 'Beta', icon: 'paperclip', count: 1234 },
  ]

  it('can be made compact: an icon, its count capped under it, the label as name and tooltip', async () => {
    const root = await mount(items, true)
    expect(root.querySelector('.tabs.compact')).not.toBeNull()
    const [alpha, beta] = tabs(root)
    expect(alpha?.querySelector('svg.icon')).not.toBeNull()
    expect(alpha?.querySelector('.visually-hidden')?.textContent).toBe('Alpha')
    expect(alpha?.title).toBe('Alpha')
    expect(alpha?.querySelector('.tab-count')?.textContent?.trim()).toBe('3')
    // A count that would not fit a narrow tab is capped; its number is kept in the tooltip
    expect(beta?.querySelector('.tab-count')?.textContent?.trim()).toBe('999+')
    expect(beta?.title).toBe('Beta 1234')
    // The count is not part of the name
    expect(beta?.querySelector('.tab-count')?.getAttribute('aria-hidden')).toBe('true')
  })

  it('can be forced to show the words', async () => {
    const root = await mount(items, false)
    // A strip that can fall back to icons keeps a label to its row with an ellipsis (ui.css)
    expect(root.querySelector('.tabs.iconic')).not.toBeNull()
    expect(root.querySelector('.tabs.compact')).toBeNull()
    const [, beta] = tabs(root)
    expect(beta?.querySelector('svg.icon')).toBeNull()
    expect(beta?.querySelector('.tab-label')?.textContent).toBe('Beta')
    expect(beta?.querySelector('.tab-count')?.textContent?.trim()).toBe('1234')
    expect(beta?.hasAttribute('title')).toBe(false)
  })

  it('shows the words where there is nothing to measure', async () => {
    const root = await mount(items)
    expect(root.querySelector('.tabs.compact')).toBeNull()
    expect(tabs(root).map((tab) => tab.textContent)).toEqual(['Alpha 3', 'Beta 1234'])
  })
})

describe('a strip of tabs without an icon each', () => {
  it('never goes compact, even when asked to', async () => {
    const root = await mount(
      [
        { id: 'a', label: 'Alpha' },
        { id: 'b', label: 'Beta', icon: 'paperclip' },
      ],
      true,
    )
    expect(root.querySelector('.tabs.compact')).toBeNull()
    expect(tabs(root).map((tab) => tab.textContent)).toEqual(['Alpha', 'Beta'])
    expect(root.querySelector('svg.icon')).toBeNull()
  })

  it('leaves the words as they were: they wrap rather than end in an ellipsis', async () => {
    const root = await mount([
      { id: 'a', label: 'Alpha' },
      { id: 'b', label: 'Beta' },
    ])
    expect(root.querySelector('.tabs.iconic')).toBeNull()
  })
})
