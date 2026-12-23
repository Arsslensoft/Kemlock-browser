import { describe, expect, it } from 'vitest'
import { sameOrParentHost, websiteOf } from './site'

describe('the website a page is saved as', () => {
  it.each([
    ['https://accounts.example.com/sign-in', 'accounts.example.com'],
    ['http://192.168.1.20:8080/admin', '192.168.1.20'],
    ['http://localhost:3000/', 'localhost'],
    ['http://NAS/login', 'http://nas'],
    ['http://nas:5000/login', 'http://nas:5000'],
    ['https://[FD00:0::1]:8443/', 'https://[fd00::1]:8443'],
  ])('is for %s: %s', (address, website) => {
    expect(websiteOf(address)).toBe(website)
  })

  it('is none for what is no web page', () => {
    expect(websiteOf('about:blank')).toBeNull()
    expect(websiteOf('')).toBeNull()
  })
})

describe('the hosts two steps of a sign-in are joined over', () => {
  it('are a one-label or IPv6 host and itself alone', () => {
    expect(sameOrParentHost('nas', 'nas')).toBe(true)
    expect(sameOrParentHost('nas', 'files.nas')).toBe(false)
    expect(sameOrParentHost('[fd00::1]', '[fd00::1]')).toBe(true)
    expect(sameOrParentHost('[fd00::1]', '[fd00::2]')).toBe(false)
  })
})
