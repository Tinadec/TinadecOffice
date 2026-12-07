import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]))
  return value
}

const raw = (await readFile(process.argv[2], 'utf8')).replace(/^\uFEFF/, '')
process.stdout.write(createHash('sha256').update(JSON.stringify(canonical(JSON.parse(raw))), 'utf8').digest('hex'))
