#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const office = fileURLToPath(new URL('../', import.meta.url))
const source = realpathSync(path.join(office, 'TinadecCore'))
const target = realpathSync(process.env.TINADEC_CORE_TARGET ?? path.resolve(office, '../TinadecCore'))
const dryRun = process.argv.includes('--dry-run')
const commit = process.argv.includes('--commit') && !dryRun
const branch = process.env.TINADEC_CORE_SYNC_BRANCH ?? 'Office'
const protectedNames = new Set(['.git', 'bin', 'obj', 'data', 'artifacts', '.vs', 'testresults', '.idea', 'sync.md', '.gitignore', '.gitattributes', '.dockerignore'])
const protectedPaths = new Set(['api/dockerfile', '.github/workflows/core-pack.yml'])

function managed(file) {
  const lower = file.toLowerCase()
  return !lower.split('/').some(part => protectedNames.has(part)) && !protectedPaths.has(lower)
}

function git(cwd, args, input) {
  return execFileSync('git', ['--no-optional-locks', '--literal-pathspecs', ...args], { cwd, input, encoding: 'utf8' })
}

function names(output) {
  return output.split('\0').filter(Boolean)
}

function checkedPath(root, file) {
  let current = root
  for (const part of file.split('/')) {
    current = path.join(current, part)
    if (lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('Refusing to follow link: ' + current)
  }
  return current
}

const outside = (parent, child) => path.relative(parent, child).split(path.sep)[0] === '..' || path.isAbsolute(path.relative(parent, child))
if (path.relative(target, realpathSync(git(target, ['rev-parse', '--show-toplevel']).trim())) || !outside(target, source) || !outside(source, target))
  throw new Error('Expected a separate mirror repository root: ' + target)
if (commit && git(target, ['branch', '--show-current']).trim() !== branch) throw new Error('Switch the mirror to ' + branch + ' before committing')
if (!dryRun && git(target, ['diff', '--cached', '--name-only', '-z'])) throw new Error('The mirror index must be clean before syncing')

const tracked = new Set(names(git(target, ['ls-files', '-z'])).filter(managed))
const modified = new Set(names(git(target, ['ls-files', '--modified', '-z'])))
const candidates = names(git(source, ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', '.'])).filter(managed)
const current = candidates.filter(file => existsSync(checkedPath(source, file)))
const present = new Set(current)
const history = names(git(office, ['log', '--no-renames', '--diff-filter=AD', '--format=', '--name-only', '-z', '--', 'TinadecCore/']))
const historical = new Set([...candidates, ...history.map(file => file.slice('TinadecCore/'.length))])
const stale = [...tracked].filter(file => !present.has(file) && historical.has(file))
const directories = new Set(['Observability'])
const changes = []
const conflicts = []

for (const file of current) {
  const destination = checkedPath(target, file)
  let bytes = readFileSync(path.join(source, file))
  if (file.endsWith('.csproj')) bytes = Buffer.from(bytes.toString().replaceAll('GPL-3.0-or-later', 'MIT'))
  if (existsSync(destination)) {
    if (bytes.equals(readFileSync(destination))) continue
    if (!tracked.has(file)) conflicts.push(file)
  }
  if (modified.has(file)) conflicts.push(file)
  changes.push([destination, bytes])
}
for (const file of stale) {
  const destination = checkedPath(target, file)
  if (existsSync(destination) && modified.has(file)) conflicts.push(file)
  for (let dir = path.posix.dirname(file); dir !== '.'; dir = path.posix.dirname(dir)) directories.add(dir)
}

const revision = git(office, ['rev-parse', '--short', 'HEAD']).trim()
console.log('[sync-tinadec-core]', dryRun ? 'DRY RUN' : 'sync', revision, '\u2192', target, 'changed:', changes.length, 'removed:', stale.length)
for (const file of stale) console.log('  -', file)
if (conflicts.length) {
  console.warn('Mirror has local changes:', conflicts.join(', '))
  if (!dryRun) throw new Error('Resolve the mirror changes before syncing')
}
if (!dryRun) {
  for (const file of stale) {
    const destination = path.join(target, file)
    if (existsSync(destination)) unlinkSync(destination)
  }
  for (const dir of [...directories].sort((left, right) => right.length - left.length)) {
    const destination = checkedPath(target, dir)
    if (existsSync(destination) && readdirSync(destination).length === 0) rmdirSync(destination)
  }
  for (const [destination, bytes] of changes) {
    mkdirSync(path.dirname(destination), { recursive: true })
    writeFileSync(destination, bytes)
  }
  if (commit) {
    git(target, ['add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'], [...current, ...stale].join('\0') + '\0')
    if (git(target, ['diff', '--cached', '--name-only', '-z']))
      console.log(git(target, ['commit', '-m', 'chore(sync): sync from TinadecOffice@' + revision]).trim())
  }
}
