// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { MEDIA_URL_PREFIX, encodeMediaPathToken, normalizeBackgroundSettings, normalizeFileSource } from './useBackground'

/** Persisted values from releases before the app://bundle media boundary. */
describe('background migration compatibility', () => {
  it('re-addresses persisted file:// media through the served media scheme', () => {
    expect(normalizeFileSource('file:///C:/Users/image.jpg'))
      .toBe(`${MEDIA_URL_PREFIX}${encodeMediaPathToken('C:/Users/image.jpg')}`)
  })

  it('converts legacy 0–1 opacity values into the current percent contract', () => {
    expect(normalizeBackgroundSettings({ opacity: 0.5 }).opacity).toBe(50)
    expect(normalizeBackgroundSettings({ opacity: 1 }).opacity).toBe(100)
    expect(normalizeBackgroundSettings({ opacity: 0.05 }).opacity).toBe(5)
  })
})
