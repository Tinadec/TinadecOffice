/**
 * Built-in vector SVG character silhouettes & curated theme ink palette for Companion Bots.
 *
 * Inspired by DS Bot's three-quarter silhouette character system:
 * - Each character is a high-recognition 100x100 silhouette with eye cutouts punched via SVG mask
 *   so the surface behind the avatar shines through cleanly.
 * - Any new or unconfigured Bot deterministically receives a character + vivid ink hashed from
 *   its ID or display name (FNV-1a -> mulberry32 for ink, murmur3 fmix32 for shape), completely
 *   eliminating missing avatars and gray fallback glyphs.
 * - Encoded avatar keys stay compact (<= 40 chars) to fit Core's `AvatarKey` column (max 64)
 *   while preserving 100% backwards compatibility with existing pixel pet slugs and Live2D IDs.
 */

export interface CompanionCharacterPaint {
  readonly d: string
  readonly fill: string
  readonly opacity: number
}

export type CompanionCharacterEye = readonly [
  cx: number,
  cy: number,
  width: number,
  height: number,
  tilt: number,
]

export interface CompanionCharacterDef {
  readonly id: CompanionCharacterId
  readonly label: string
  readonly body: string
  readonly paints?: readonly CompanionCharacterPaint[]
  readonly eyes: readonly CompanionCharacterEye[]
}

export const COMPANION_CHARACTER_LIST = [
  {
    id: 'whale',
    label: 'Whale',
    body: 'M65.3 20.9l5.1 .1 4.8 .9 4.8 1.7 4.3 2.3 3.8 3.1 3 3.4 2.3 3.8 1.6 4.3 .9 4.3 0 4.8-.8 4.8-1.4 4.3-2.3 4.3-3.2 4.3-3.4 3.3-4.3 3.1-7.2 3.5-7.6 1.7-7.2 .1-9.6-1.6-3.3-1-2.9-1.7-8.8-8.9-6-4.7-3.3-.5-7.7 1.1-4.8-.1-4.7-1.2-1.9-1.2-1-1-.5-1.5 .4-1.4 1.1-1.3 1.9-1.3 4.7-1.5 7.7-.6 1.1-.5 .7-1 0-1.4-2.8-7.2-1.2-5.3-.1-4.3 .4-1.4 .9-1.2 1.9-.2 2 1 2.2 2.3 2.2 3.4 3.2 7.6 1.9 9.7 .5-.1 1.1-7.2 1.8-4.8 3.2-5.2 3.9-4.3 4.9-3.9 5.6-2.9 5.8-1.9z',
    paints: [
      {
        d: 'M93.3 55.8l1-.3 .1 1.2-2.4 5.3-3.4 4.8-3.8 3.8-4.8 3.4-5.7 2.8-4.8 1.5-4.8 .4 20.1-17.4 5.2-3.7z',
        fill: '#ffffff',
        opacity: 0.92,
      },
    ],
    eyes: [[72.5, 48.4, 9.3, 23, -15.8], [85.6, 43.4, 7, 22.9, -21.2]],
  },
  {
    id: 'star',
    label: 'Star',
    body: 'M40.1 4.4l1.5-.4 1.9 .1 5.2 1.1 1.9 .9 13.2 14.9 17.1-.8 5.2 1.1 1.8 .9 1.7 1.6 .7 2.4-.4 1.9-9.7 23.6 5.6 23.7 .1 1.9-.6 1.4-2.1 1.8-2.3 .5-19.9-1.8-16.6 15.5-1.9 1-1.9 .3-7-1.5-2.6-2.1-.9-2.4-2.8-24.1-16-13.6-1.1-1.5-.5-1.9 .4-1.9 1.2-1.5 18.9-13.6 7.1-24.6 1-1.7z',
    eyes: [[53.9, 53.4, 7.2, 18.8, -10], [65.1, 49.2, 7.2, 18.8, -10]],
  },
  {
    id: 'moon',
    label: 'Moon',
    body: 'M44.4 4.3l8-.1 11.7 2.5 6.6 2.6 5.6 3.8 5.6 5.7 4.4 7.1 3.1 7.9 1.5 8.5 .1 9.4-1.6 9.4-3.2 8.9-4.9 8.4-5.9 6.8-7 5.4-7.5 3.6-8 1.7-7.5-.2-10.7-2.3-5.8-2.1-5-3-5.3-4.7-4.7-6.1-3.4-7.1-1.6-6.1 .3-4.2 .5-.9 .9-.4 7.5 1.7 6.1 5.3 1.5 0 2.8-1.1 2.5-1.8 2.3-2.3 2.2-3.1 2.7-6.3 .9-7-.9-6.6-1.3-3.1-1.6-2.5-1.8-1.9-1.3-.7-2.8 .9-6.1 3.1-1.9 .4-7-1.6-.7-1.2 .1-1.9 1.1-3.7 2.2-3.8 3.9-4.8 4.3-4.1 4.6-3.2 4.7-2.5 4.7-1.7z',
    eyes: [[61.3, 54.8, 6.9, 18.1, -10], [72.4, 50.7, 6.9, 18.1, -10]],
  },
  {
    id: 'cloud',
    label: 'Cloud',
    body: 'M43.6 11.6l6.7 .1 6.6 1.9 5.3 3.4 7.7 7.9 11.3 2.5 3.6 1.6 3.6 2.5 4.1 4.7 2.6 5.7 .9 6.6-1.1 6.5-1.5 3.6-1.9 2.9-4.9 5.3-17 11.4-6.8 3.5-8.9 2.8-9.5 1.3-13.1 2.5-6.5 .2-5.9-1.1-4.2-1.8-3.6-2.6-2.7-3-2.2-3.6-1.5-4.2-.7-4.1 .2-4.2 1-4.1 1.5-3.6 2.4-3.6 8.6-8.8 1.8-2.5 1.3-2.9 2.5-10.7 1.7-3.6 2.2-3.2 3.5-3.6 3.9-2.7 4.5-1.9z',
    eyes: [[55.7, 62.2, 8.5, 20.1, -10.7], [74.4, 55.5, 6.8, 20, -11.5]],
  },
  {
    id: 'spark',
    label: 'Spark',
    body: 'M32.9 4.3l2.9-.2 2.3 1 21.5 19.1 1.5-.7 2.4-2.3 1.9-1.1 2.3-.1 2.1 1.2 1.2 1.7 3.1 7.6 8.4 13.9 2.6 6.5 1.2 6.2-.2 7-1.6 7-3.1 6.4-4.4 5.8-5.3 4.8-6.3 3.9-6.4 2.4-7 1.4-7 .1-6.9-1.2-6.4-2.4-5.8-3.7-5-4.8-3.7-5.5-2.4-6.1-.9-4-.3-4.1 .3-4.6 .8-4.1 2.5-7 6-11 1.8-4.1 .9-3.4 3.4-21.5 1.2-2.5z',
    eyes: [[60.7, 67.1, 8.3, 19.7, -11.2], [76.9, 61, 6.2, 19.6, -12.1]],
  },
  {
    id: 'bear',
    label: 'Bear',
    body: 'M63.8 4.5l5.2-.4 4.9 1.4 3.9 2.8 2.9 4.4 1 3.2 .1 3.9-.5 2.7-1.7 4.4-.2 2.1 .9 2.2 3.8 4.4 2.6 3.8 1.9 3.9 1.3 3.8 1 4.4 .3 4.9-.3 4.9-1.1 4.9-2.8 7.1-4.3 6.7-5.7 5.9-6.9 4.7-7.6 3.3-7.7 1.8-8.2 .2-7.6-1.3-7.1-2.7-6.6-4.3-5.4-5.5-3.6-6.1-2.5-7.1-.8-7.1 .6-7.1 2.1-7.1-3.5-3.3-2.3-3.8-1.1-4.3 .5-5 1.3-3.2 2.5-3.3 2.9-2.2 3.8-1.5 4.4-.4 3.9 .8 3.8 2 3.2 3.3 7.1-2.9 8.2-2 1.1-.7 .9-1.3 1.3-6.1 2.2-4 3.3-3.1z',
    eyes: [[62.1, 63.9, 9, 21.4, -11.5], [80.4, 57, 6.7, 21.3, -13.3]],
  },
  {
    id: 'puppy',
    label: 'Puppy',
    body: 'M48.2 13.7l4.1 0 4.3 .5 7.7 2.3 3.8-2.2 3.9-.5 3.2 .8 2.8 1.7 2.2 2.7 15 26.4 .8 4.4-.3 2.2-.9 2.2-2.6 3.1-3.8 1.9-3.8 .2-3.9-1.3-3.8 6.5-4.9 5.5-5.5 4.2-6.6 3.2-4.4 1.3-4.3 .8-5 .2-4.3-.4-4.4-1-4.4-1.6-3.8-2-3.9-2.8-.4 .8-1.4 7.1-1.2 2.2-1.9 2-2.7 1.6-2.8 .6-2.7-.1-2.7-.9-2.3-1.5-1.8-2.2-1.2-2.8-.3-2.7 5.5-34.5 1.1-3.2 1.3-1.7 1.8-1.7 4.1-1.6 5.4-7.7 3.4-3.3 3.8-2.8 4.3-2.4 4.4-1.8 4.4-1.1z',
    eyes: [[58, 51.9, 8.8, 20.6, -11.1], [74.8, 45.6, 6.3, 20.5, -12.6]],
  },
  {
    id: 'kitty',
    label: 'Kitty',
    body: 'M62.4 4.2l1.6-.1 1.5 1.2 7.4 21.3 3.7 6.4 6.2 7.4 3.1 5.9 1.5 4.8 .7 5.3-.2 5.4-1.1 5.3-3 7.4-4.4 6.4-5.3 5.4-6.9 4.6-7.5 3.1-8 1.7-8 .2-7.4-1.4-4.3-1.5-3.7-1.8-3.8-2.5-3.1-2.7-2.7-3-2.5-3.7-1.9-3.7-1.4-4.3-.9-5.3 .1-5.8 1.4-7 1.6-4.2 2-3.8 .8-3.2 .2-20.2 1.1-1.4 1.1-.3 1.1 .3 12.2 9.7 5.9-2.5 8-2.1 3.2-1.8 2.3-2.4 8.3-16z',
    eyes: [[59.6, 65.1, 9.4, 22.6, -11.9], [77.5, 58.4, 7, 22.5, -14]],
  },
  {
    id: 'bunny',
    label: 'Bunny',
    body: 'M49.3 4.4l1.5-.4 2 1.2 1.6 2.7 1.2 3.4 1.6 8.9 .2 6-.2 6.4 .6 3 2.4 2.5 5.4 3 3.4 2.4 5.1 5.5 2.4 3.9 1.7 4 1.1 4.4 .4 4.5-.5 5.9-1.6 5.5-2.8 5.4-3.6 4.5-4.6 3.8-4.9 2.7-5.5 1.7-5.9 .7-6-.5-5.4-1.7-4.9-2.5-4.7-3.7-3.8-4.5-2.7-4.9-1.8-5.5-.7-5.9 .6-6.5 1.9-5.9 3.1-5.4 4.6-5.5-.4-2-3.4-8.4-1.8-6.9-.6-6.9 .3-3 .6-2 1.3-1.4 2-.1 2.5 1.5 2.1 2.5 4 6.9 2.1 5.5 1.7 5.9 1.5 2.1 1.8-1.6 .7-2-.4-12.4 1-8.9 1.6-4.9z',
    eyes: [[59.2, 69.2, 8.2, 19.3, -12], [72.9, 64, 5.6, 19.1, -15.4]],
  },
  {
    id: 'octopus',
    label: 'Octopus',
    body: 'M41.9 4.2l4.4-.2 4.5 .3 8 2 4 1.7 3.5 2.1 3.4 2.7 2.8 3 2.4 3.3 1.9 3.4 1.5 4 .8 4 .3 4-.3 4.5-.9 4-1.4 4 1.4 1.5 9.8 5.7 1.7 1.5 1.2 1.6 .9 2.3 .4 2.3-.2 2.3-.8 2.3-1.6 2.2-2.2 1.8-2.9 1.1-2.3 .1-2.2-.3-6.6-3.2 2.7 6.2 .2 4-.6 2.3-1.4 2.3-1.8 1.7-1.7 1-4 .8-4-.9-2.8-2-2.3-3.6-.3 .7 .2 5.7-1.6 3.8-1.7 1.8-2 1.3-2.6 .8-2.3 .1-3.4-.9-3-2.3-1.7-2.8-1.3-5.2-.3-.6-.6 .1-3.1 7.9-2 2.9-1.7 1.3-2.3 1-2.3 .4-2.3-.2-2.4-.8-2.4-1.7-1.7-2.3-.9-2.3-.3-2.3 .3-2.2 4.8-13.8 .4-3.4-1.2-3.4-6.9-7.9-3.4-6.4-1.2-4-.6-4 0-4 .5-4.5 1.6-5.2 2.5-5.1 3.2-4.6 4.3-4.3 5-3.7 5.3-2.7 5.7-1.9z',
    eyes: [[53.6, 44.1, 8.6, 19.9, -10], [71.1, 37.5, 6.1, 19.9, -10]],
  },
  {
    id: 'sprout',
    label: 'Sprout',
    body: 'M63.2 4.1l3 .2 1.2 .8 .7 1.1 .3 1.6-.2 2.1-1.6 4.2-3.6 5-4.7 4.4-4.8 3-5.4 1.7-.3 1.1 .4 2.6 .6 .5 4.7-.1 4.3 .5 6.3 1.7 6.3 3.2 5.7 4.9 4.4 6.1 2.6 6.8 .8 7.4-1.1 7.4-2.4 6.3-3.7 5.7-4.8 5-5.7 4-6.3 2.8-6.9 1.6-6.8 .2-6.8-1-4.8-1.6-4.7-2.5-4.1-3.2-3.5-3.7-2.7-4.2-2-4.7-1.1-4.7-.4-5.3 .6-4.7 1.2-4.8 2.1-4.7 2.8-4.2 3.4-3.9 4.2-3.5 4.8-2.9 5.4-2.3 0-1.6-.2-.4-3.1 1.6-3.7 .7-3.7-.2-3.7-.9-3.1-1.5-2.6-2.1-1.4-2.4 0-2.1 .9-1.6 1.5-1.2 2.6-1 2.7-.4 5.7 .5 6.3 2.6 .3-3.1 1.3-1.9 2.1-.7 2.6 .9 4-5.7 4.4-4.5 5.1-3.3z',
    eyes: [[59.4, 69.3, 8.7, 20.6, -11.1], [75.5, 63.2, 6.3, 20.6, -12.6]],
  },
  {
    id: 'bloom',
    label: 'Blossom',
    body: 'M45 4.1l3-.1 2.9 .4 2.9 .9 2.8 1.5 2.4 1.9 2.1 2.3 3 5.3 4-1.3 4.6-.4 4.6 .9 4 2 3.7 3.3 2.7 4 1.5 4.6 .4 4.6-.7 4.6-1.9 4.6-2.2 3.3-4.1 3.6-.5 1.1 3.1 4.1 1.6 2.8 1.2 3.5 .6 3.4-.1 4.1-.8 3.4-1.4 3.5-1.9 2.9-2.3 2.5-2.8 2-3 1.5-2.8 .9-3.5 .3-2.8-.2-6.4-2-2.8 4.9-4.1 3.9-5.1 2.5-5.8 .8-4-.6-4-1.7-3.5-2.6-2.5-3.1-2.3-4.6-.9-4.6 .3-5.1 1.4-4.6-6.3-2.6-2.7-2-2.2-2.3-1.8-2.9-1.2-2.9-.8-3.4-.2-3.5 .4-3.4 1.1-3.5 1.8-3.4 2.2-2.9 2.8-2.4 2.9-1.7 3.4-1.2 4.1-.5 .3-.5-.9-5.2 .3-4.6 1.3-4.6 2.4-4.1 2.6-2.8 3.1-2.3 3.5-1.5z',
    eyes: [[54.2, 55.2, 8, 18.1, -10], [69.4, 49.5, 5.1, 18.1, -10]],
  },
  {
    id: 'acorn',
    label: 'Acorn',
    body: 'M47.6 4l2.1 .6 1.3 1.5 .4 1.5-.4 5.2 .3 .3 8.8-.1 7.7 1 7.3 2.1 5.7 2.9 3.6 2.9 2.6 3 1.8 3.4 .9 3.7 0 4.1-1 3.6-1.7 2.2-3.9 3 2.9 8.3 .9 8.3-.9 8.3-2.7 7.7-4.2 6.8-2.9 3.1-3.2 2.6-6.7 3.8-3.7 1.2-4.1 .8-7.2 0-7.3-1.7-7-3.6-5.9-5.1-4.8-6.3-3.3-7.3-1.8-7.7-.1-8.3-4.5-1.5-2.6-1.7-2.6-4.1-1.1-4.1 0-4.2 1.2-4.1 2.2-4.1 2.8-3.7 5.2-4.6 6.3-3.8 7.2-3.2 8.3-2.3 .9-8.3 1.2-1.4z',
    eyes: [[63.6, 63.3, 9.6, 22.7, -11.9], [79.5, 57.3, 6.5, 22.5, -15.5]],
  },
  {
    id: 'squircle',
    label: 'Squircle',
    body: 'M54.5 4.2l3.9-.2 3.7 .3 11.6 2.7 3.1 1.6 2.8 1.9 2.6 2.7 2.2 3.1 2.4 4.8 1.9 5.8 3.7 19.4 .8 11.1-.4 4.7-1 4.7-1.3 3.5-1.8 3.4-4.8 5.8-6.4 4.7-8 4-14.2 5.3-9.5 2.2-7.4 .1-10.5-2.2-5.3-2.5-4.3-3.7-3.3-4.8-2.7-6.3-2.4-9.5-2.8-17.9-.2-7.8 1.3-7.9 2.2-5.3 2.8-4.2 4.1-4.2 4.3-3.1 6.3-3.4 11.6-4.6 7.9-2.7z',
    eyes: [[52.6, 52.4, 8.4, 22.1, -10], [67.3, 46.9, 8.4, 22.1, -10]],
  },
  {
    id: 'gumdrop',
    label: 'Gumdrop',
    body: 'M38.7 4.5l4.4-.5 4.6 .8 4.1 1.9 3.7 3.2 23.2 36.6 2.3 5 1.4 5.1 .7 6.4-.7 6.4-1.8 6.1-3.1 5.7-4.1 5.1-5.2 4.2-5.8 3.1-6 1.8-6.4 .6-6.4-.6-6-1.8-5.9-3.1-5.1-4.2-4.1-5.1-3-5.4-1.9-6.4-.7-6 .5-5.9 9-41.6 2-4.1 2.6-3.2 3.4-2.5z',
    eyes: [[52.1, 40.3, 9.7, 22.9, -15.2], [64.8, 35.6, 6.3, 23, -27]],
  },
  {
    id: 'peanut',
    label: 'Peanut',
    body: 'M43.5 4l6.6 .7 5.8 2.2 5.4 3.8 4.1 4.7 2 3.8 1.4 4.3 1.3 11.9 1 4.3 1.6 3.8 5.8 10.5 1.4 3.8 .8 4.3 .1 6.2-1 5.7-2.1 5.5-3.2 4.9-4.1 4.3-4.8 3.4-5.6 2.4-5.7 1.3-6.1 .1-5.8-1.1-5.7-2.2-4.7-3.1-4.3-4.1-3.3-4.8-2.5-5.7-1.2-5.7-.1-6.7 1.7-9 .4-4.3-.5-4.7-2.5-9.6-.6-3.8 .2-5.2 1.2-5.2 1.5-3.4 2.2-3.3 2.5-2.9 2.8-2.3 3.4-2.1 3.4-1.4 3.8-.9z',
    eyes: [[50.9, 31.5, 8.7, 20.5, -11.9], [64.2, 26.5, 5.7, 20.3, -16.3]],
  },
  {
    id: 'saucer',
    label: 'Saucer',
    body: 'M45 22.7l6.7 .1 6.7 1.9 4.3 2.5 3.5 3.1 2.8 3.5 2.5 4.5 6.8 .9 5.6 1.2 4.5 1.6 3.5 2.1 2.8 2.8 1.3 3.5-.5 3.5-2 3.5-2.6 2.8-3.5 2.8-4.5 2.8-5.1 2.6-12 4.4-13.6 3.1-13.6 1.5-12.6-.3-5.5-.7-5-1.2-4.1-1.6-3.5-2-2.8-3.1-1.1-3 .5-3.5 2-3.6 2.7-3 3.7-2.9 10.3-5.6 .7-5.1 1.5-4.5 2.6-4.5 3.1-3.5 3-2.4 3.5-2 3.5-1.4z',
    eyes: [[53.6, 45, 7.8, 18.4, -14.5], [66.2, 40.3, 5, 18.3, -25.1]],
  },
  {
    id: 'beacon',
    label: 'Beacon',
    body: 'M40 4.1l2.7 0 2.5 .9 2 1.7 1.1 2.1 .5 2-.2 2.1-2.1 4.1-.4 1.6 1.5 7.7 9-3.1 4.1-.2 18.5 4 3.1 1.6 2.4 2.3 1.3 2.1 .9 2.6 5.8 33.4-.4 3.1-1.3 3.1-2 2.5-2.6 1.9-41.7 15.7-4.1 .7-19.6-4-3.5-1.9-2.5-2.5-1.2-2.1-.8-2.6-5.7-32.9 .4-3.1 1-2.7 1.7-2.5 2.4-1.9 28.4-10.9-1.5-9.3-.7-1-3.5-3.3-.9-1.9-.4-2 .5-2.6 1.1-2.1 1.7-1.5z',
    eyes: [[55.5, 65.3, 8.4, 22.1, -10], [74.2, 58.3, 8.4, 22.1, -10]],
  },
  {
    id: 'pebbles',
    label: 'Pebbles',
    body: 'M47.3 4.5l2.7-.4 2.7 .1 13.7 3 4.3 2.1 3.3 3.4 1.3 2.2 1 2.8 2 12-.5 4.3-3.1 7.7 .2 .5 8.4 1.9 2.7 1 3.3 2.1 2.7 2.8 2.4 4.3 1.4 6.5 .1 4.4-.8 3.8-1.3 2.7-2 2.8-2.4 2.2-2.7 1.6-45.5 17-3.3 .6-3.2-.2-19.2-4.2-4.9-2.8-3.4-3.8-1.9-4.4-1.3-7.7 .2-3.2 .8-2.8 1.3-2.7 2-2.7 3.2-2.8 7.9-3.8 2.5-2.2-.4-1.6-5.4-6.1-1.8-3.8-2.3-12.5 .2-3.3 .7-2.7 2.6-4.4 2.2-2 2.2-1.4z',
    eyes: [[51.2, 34.1, 6.9, 18.1, -10], [66.4, 28.4, 6.9, 18.1, -10]],
  },
  {
    id: 'plus',
    label: 'Plus',
    body: 'M44.6 4.3l3.3-.1 11.9 2.5 2.5 1.3 1.3 1.4 .7 1.6 2.1 11.4 4.1-1.2 2.1 0 12.3 2.6 2.8 1.6 1.2 1.5 .7 1.5 3.8 21.6-.5 3.1-1 1.5-1.3 1.3-17 6.6 3.4 20.4-.4 2.5-1.2 2.1-2.3 1.6-19 6.9-2-.2-11.9-2.5-2.5-1.3-1.3-1.4-.7-1.6-2.1-11.4-4.1 1.2-2.1 0-12.3-2.6-2.8-1.6-1.2-1.5-.7-1.5-3.8-21.6 .5-3.1 1-1.5 1.3-1.3 17-6.6-3.4-20.4 .2-2 1.1-2.2 2.6-2z',
    eyes: [[54.5, 53.1, 6.1, 15.9, -10], [64.5, 49.4, 6.1, 15.9, -10]],
  },
] as const

export type CompanionCharacterId = (typeof COMPANION_CHARACTER_LIST)[number]['id']

export const COMPANION_CHARACTERS = Object.fromEntries(
  COMPANION_CHARACTER_LIST.map((item) => [item.id, item as CompanionCharacterDef]),
) as unknown as Record<CompanionCharacterId, CompanionCharacterDef>

export const PICKER_CHARACTER_IDS: readonly CompanionCharacterId[] = COMPANION_CHARACTER_LIST.map((item) => item.id)

/** Friendly non-whale pool for deterministic default hashing on unconfigured Bots. */
export const DEFAULT_CHARACTER_IDS: readonly CompanionCharacterId[] = [
  'star',
  'moon',
  'cloud',
  'octopus',
  'spark',
  'bear',
  'puppy',
  'sprout',
  'bloom',
  'squircle',
  'gumdrop',
  'peanut',
  'bunny',
  'kitty',
  'acorn',
]

export const FALLBACK_CHARACTER_ID: CompanionCharacterId = 'gumdrop'

export const CHARACTER_ALIASES: Readonly<Record<string, CompanionCharacterId>> = Object.freeze({
  dolphin: 'whale',
  seahorse: 'whale',
  starfish: 'star',
  puffer: 'cloud',
  crab: 'octopus',
  jelly: 'octopus',
  wave: 'octopus',
  turtle: 'acorn',
  cushion: 'squircle',
  hex: 'bloom',
  zed: 'bear',
})

export interface CompanionInkDef {
  readonly id: CompanionInkId
  readonly label: string
  /** [lightModeHex, darkModeHex] */
  readonly pair: readonly [light: string, dark: string]
  /** Optional linear gradient stops (overrides solid fill on the SVG silhouette). */
  readonly gradient?: readonly (readonly [offset: number, color: string])[]
  /** Whether this ink can be chosen by deterministic default hashing. */
  readonly autoEligible: boolean
}

export const COMPANION_INK_LIST = [
  { id: 'indigo', label: 'Indigo', pair: ['#4D6BFE', '#6A84FF'] as const, autoEligible: true },
  { id: 'cobalt', label: 'Cobalt', pair: ['#2563EB', '#3B82F6'] as const, autoEligible: true },
  { id: 'cyan', label: 'Cyan', pair: ['#06B6D4', '#22D3EE'] as const, autoEligible: true },
  { id: 'emerald', label: 'Emerald', pair: ['#10B981', '#34D399'] as const, autoEligible: true },
  { id: 'amber', label: 'Amber', pair: ['#FFB020', '#F59E0B'] as const, autoEligible: true },
  { id: 'tangerine', label: 'Tangerine', pair: ['#FF6B1A', '#FF8A2E'] as const, autoEligible: true },
  { id: 'coral', label: 'Coral', pair: ['#FF3E51', '#FF5A7A'] as const, autoEligible: true },
  { id: 'rose', label: 'Rose', pair: ['#F43F85', '#FB7185'] as const, autoEligible: true },
  { id: 'violet', label: 'Violet', pair: ['#8B5CF6', '#A78BFA'] as const, autoEligible: true },
  { id: 'brown', label: 'Bronze', pair: ['#9A6B44', '#B6885E'] as const, autoEligible: false },
  { id: 'slate', label: 'Slate', pair: ['#64748B', '#94A3B8'] as const, autoEligible: false },
  { id: 'ink', label: 'Monochrome', pair: ['#141416', '#F1F2F4'] as const, autoEligible: false },
  {
    id: 'aurora',
    label: 'Aurora',
    pair: ['#00B8D4', '#2EE6E0'] as const,
    gradient: [
      [0, '#A4FFB0'],
      [0.42, '#00F0E4'],
      [1, '#2E9EF7'],
    ] as const,
    autoEligible: false,
  },
] as const

export type CompanionInkId = (typeof COMPANION_INK_LIST)[number]['id']

export const COMPANION_INKS = Object.fromEntries(
  COMPANION_INK_LIST.map((item) => [item.id, item as CompanionInkDef]),
) as unknown as Record<CompanionInkId, CompanionInkDef>

export const PICKER_INK_IDS: readonly CompanionInkId[] = COMPANION_INK_LIST.map((item) => item.id)

export const DEFAULT_INK_IDS: readonly CompanionInkId[] = COMPANION_INK_LIST
  .filter((item) => item.autoEligible)
  .map((item) => item.id)

export const FALLBACK_INK_ID: CompanionInkId = 'indigo'

const INK_ALIASES: Readonly<Record<string, CompanionInkId>> = Object.freeze({
  deepseek: 'indigo',
  blue: 'cobalt',
  sky: 'cyan',
  green: 'emerald',
  yellow: 'amber',
  orange: 'tangerine',
  red: 'coral',
  magenta: 'rose',
  gray: 'slate',
  graphite: 'slate',
  black: 'ink',
  charcoal: 'ink',
})

const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i
const VECTOR_PREFIX = 'vector:'
const CUSTOM_IMAGE_PREFIX = 'img:'
const IMAGE_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function isHexInk(value: string | null | undefined): value is string {
  return typeof value === 'string' && HEX_COLOR_RE.test(value.trim())
}

export function resolveCharacterId(value: string | null | undefined): CompanionCharacterId | null {
  if (typeof value !== 'string') return null
  const normalized = value.trim().toLowerCase()
  if (!normalized) return null
  if (Object.prototype.hasOwnProperty.call(COMPANION_CHARACTERS, normalized)) {
    return normalized as CompanionCharacterId
  }
  return CHARACTER_ALIASES[normalized] ?? null
}

export function resolveInkId(value: string | null | undefined): CompanionInkId | null {
  if (typeof value !== 'string') return null
  const normalized = value.trim().toLowerCase()
  if (!normalized) return null
  if (Object.prototype.hasOwnProperty.call(COMPANION_INKS, normalized)) {
    return normalized as CompanionInkId
  }
  return INK_ALIASES[normalized] ?? null
}

export function isValidInk(value: string | null | undefined): boolean {
  return isHexInk(value) || resolveInkId(value) !== null
}

export function inkCssVar(ink: string | null | undefined): string {
  if (isHexInk(ink)) return ink.trim()
  const resolved = resolveInkId(ink) ?? FALLBACK_INK_ID
  return `var(--ca-ink-${resolved}, ${COMPANION_INKS[resolved].pair[0]})`
}

export function inkSwatchBackground(ink: string | null | undefined): string {
  const resolved = resolveInkId(ink)
  if (resolved) {
    const def = COMPANION_INKS[resolved]
    if (def.gradient) {
      const stops = def.gradient.map(([offset, hex]) => `${hex} ${Math.round(offset * 100)}%`).join(', ')
      return `linear-gradient(135deg, ${stops})`
    }
  }
  return inkCssVar(ink)
}

/** FNV-1a 32-bit hash for stable cross-device deterministic defaults. */
export function fnv1a32(text: string): number {
  let value = 2166136261
  for (let index = 0; index < text.length; index += 1) {
    value = Math.imul(value ^ text.charCodeAt(index), 16777619)
  }
  return value >>> 0
}

export function defaultCharacterForSeed(seed: string | null | undefined): CompanionCharacterId {
  const trimmed = seed?.trim()
  if (!trimmed) return FALLBACK_CHARACTER_ID
  let value = fnv1a32(trimmed) | 0
  value = Math.imul(value ^ (value >>> 16), 73244475)
  value = Math.imul(value ^ (value >>> 13), 3266489909)
  const index = ((value ^ (value >>> 16)) >>> 0) % DEFAULT_CHARACTER_IDS.length
  return DEFAULT_CHARACTER_IDS[index] ?? FALLBACK_CHARACTER_ID
}

export function defaultInkForSeed(seed: string | null | undefined): CompanionInkId {
  const trimmed = seed?.trim()
  if (!trimmed) return FALLBACK_INK_ID
  const t = (fnv1a32(trimmed) + 1831565813) | 0
  let n = Math.imul(t ^ (t >>> 15), 1 | t)
  n = (n + Math.imul(n ^ (n >>> 7), 61 | n)) ^ n
  const index = Math.floor((((n ^ (n >>> 14)) >>> 0) / 4294967296) * DEFAULT_INK_IDS.length)
  return DEFAULT_INK_IDS[index] ?? FALLBACK_INK_ID
}

export interface VectorAvatarLook {
  shape: CompanionCharacterId
  color: string
}

export function defaultVectorLook(seed: string | null | undefined): VectorAvatarLook {
  return {
    shape: defaultCharacterForSeed(seed),
    color: defaultInkForSeed(seed),
  }
}

export function encodeVectorAvatar(shape: CompanionCharacterId, color: string): string {
  const safeShape = resolveCharacterId(shape) ?? FALLBACK_CHARACTER_ID
  const safeColor = isHexInk(color) ? color.trim().toLowerCase() : (resolveInkId(color) ?? FALLBACK_INK_ID)
  return `${VECTOR_PREFIX}${safeShape}:${safeColor}`
}

export function parseVectorAvatar(value: string | null | undefined): VectorAvatarLook | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed.toLowerCase().startsWith(VECTOR_PREFIX)) return null
  const rest = trimmed.slice(VECTOR_PREFIX.length)
  const [rawShape, rawColor] = rest.split(':')
  const shape = resolveCharacterId(rawShape)
  if (!shape) return null
  const color = isHexInk(rawColor) ? rawColor.trim().toLowerCase() : (resolveInkId(rawColor) ?? FALLBACK_INK_ID)
  return { shape, color }
}

export function encodeCustomImageAvatar(imageId: string): string {
  return `${CUSTOM_IMAGE_PREFIX}${imageId.trim()}`
}

export function parseCustomImageAvatarId(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed.toLowerCase().startsWith(CUSTOM_IMAGE_PREFIX)) return null
  const id = trimmed.slice(CUSTOM_IMAGE_PREFIX.length).trim()
  return IMAGE_ID_RE.test(id) ? id : null
}

export function isDirectImageSource(value: string | null | undefined): boolean {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  return (
    trimmed.startsWith('data:image/')
    || trimmed.startsWith('blob:')
    || trimmed.startsWith('http://')
    || trimmed.startsWith('https://')
    || trimmed.startsWith('/api/v1/companion-avatars/images/')
  )
}

function currentGatewayBaseUrl(): string {
  if (typeof window !== 'undefined') {
    const win = window as unknown as { tinadec?: { gatewayUrl?: () => string } }
    const url = win.tinadec?.gatewayUrl?.()
    if (url) return url.replace(/\/+$/, '')
  }
  return 'http://127.0.0.1:48730'
}

export function companionAvatarImageUrl(imageId: string): string {
  return `${currentGatewayBaseUrl()}/api/v1/companion-avatars/images/${encodeURIComponent(imageId.trim())}`
}

export function resolveDirectOrStoredImageUrl(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed) return null
  const imageId = parseCustomImageAvatarId(trimmed)
  if (imageId) return companionAvatarImageUrl(imageId)
  if (trimmed.startsWith('/api/v1/companion-avatars/images/')) {
    return `${currentGatewayBaseUrl()}${trimmed}`
  }
  if (isDirectImageSource(trimmed)) return trimmed
  return null
}

export type ResolvedCompanionAvatar =
  | { kind: 'vector'; shape: CompanionCharacterId; color: string; isDefault: boolean }
  | { kind: 'image'; src: string; imageId: string | null; fallback: VectorAvatarLook }
  | { kind: 'sprite'; slug: string; fallback: VectorAvatarLook }
  | { kind: 'live2d'; modelId: string; fallback: VectorAvatarLook }

export interface ResolveCompanionAvatarInput {
  avatar?: string | null
  companionId?: string | null
  name?: string | null
  imageSrc?: string | null
  shape?: string | null
  color?: string | null
  live2dIds?: readonly string[]
}

/**
 * Resolves a Companion Bot's visual representation.
 * Priority: explicit imageSrc -> explicit shape override -> stored avatar (vector / custom image /
 * Live2D / legacy pixel pet sprite) -> deterministic default vector hashed from ID or name.
 */
export function resolveCompanionAvatar(input: ResolveCompanionAvatarInput): ResolvedCompanionAvatar {
  const seed = input.companionId?.trim() || input.name?.trim() || ''
  const fallback = defaultVectorLook(seed)

  const directOverride = resolveDirectOrStoredImageUrl(input.imageSrc)
  if (directOverride) {
    return {
      kind: 'image',
      src: directOverride,
      imageId: parseCustomImageAvatarId(input.imageSrc),
      fallback,
    }
  }

  const explicitShape = resolveCharacterId(input.shape)
  if (explicitShape) {
    const color = isHexInk(input.color)
      ? input.color.trim().toLowerCase()
      : (resolveInkId(input.color) ?? fallback.color)
    return { kind: 'vector', shape: explicitShape, color, isDefault: false }
  }

  const raw = input.avatar?.trim() ?? ''
  if (!raw) {
    const color = isHexInk(input.color)
      ? input.color.trim().toLowerCase()
      : (resolveInkId(input.color) ?? fallback.color)
    return { kind: 'vector', shape: fallback.shape, color, isDefault: true }
  }

  const parsedVector = parseVectorAvatar(raw)
  if (parsedVector) {
    return { kind: 'vector', shape: parsedVector.shape, color: parsedVector.color, isDefault: false }
  }

  const storedImageUrl = resolveDirectOrStoredImageUrl(raw)
  if (storedImageUrl) {
    return {
      kind: 'image',
      src: storedImageUrl,
      imageId: parseCustomImageAvatarId(raw),
      fallback,
    }
  }

  if (input.live2dIds?.includes(raw)) {
    return { kind: 'live2d', modelId: raw, fallback }
  }

  return { kind: 'sprite', slug: raw, fallback }
}

let maskSerial = 0
export function nextAvatarMaskId(): string {
  maskSerial += 1
  return `ca-mask-${maskSerial}`
}
