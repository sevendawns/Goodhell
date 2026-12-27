// Check both the Git index and the working files. Never inspect a real profile.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync, lstatSync } from 'node:fs'
import { posix } from 'node:path'
import { fileURLToPath } from 'node:url'

process.chdir(fileURLToPath(new URL('..', import.meta.url)))
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 10_000_000 })
const entries = git('ls-files', '--stage', '-z')
  .split('\0')
  .filter(Boolean)
  .map(x => x.split('\t'))
const files = new Set(entries.map(([, name]) => name))
const read = p => readFileSync(p, 'utf8')
const pkg = JSON.parse(read('package.json'))
const lock = JSON.parse(read('package-lock.json'))
assert(/^\d+\.\d+\.\d+$/.test(pkg.version))
assert.equal(lock.version, pkg.version)
assert.equal(lock.packages[''].version, pkg.version)
assert.equal(pkg.license, 'MIT')
assert(read('tools/Goodhell.cs').includes('AssemblyFileVersion("' + pkg.version + '.0")'))
assert(read('server/main.mjs').includes("version: '" + pkg.version + "'"))
for (const entry of Object.values(lock.packages)) {
  if (!entry.resolved) continue
  assert.equal(new URL(entry.resolved).origin, 'https://registry.npmjs.org')
  assert(entry.integrity?.startsWith('sha512-'))
}
for (const p of [
  'README.md',
  'LICENSE',
  'THIRD_PARTY_NOTICES.md',
  'CHANGELOG.md',
  'SECURITY.md',
  'docs/providers.md',
  'server/main.mjs',
  'package-lock.json',
]) {
  assert(files.has(p), 'Missing from Git: ' + p)
}
const binary = /\.(?:ico|png|woff2)$/i
const unpublishable =
  /(^|\/)(?:\.run|data|runtime|vendor|node_modules|dist|test-artifacts|releases|backups?|\.env(?:\..*)?|auth\.json|credentials\.json|cookies\.txt)(?:$|\/)|\.(?:exe|dll|pdb|db|sqlite.*|gguf|onnx|zip|pem|key|part|log|bak|jsonl|dmp|lnk)$/i
const secret =
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|(?:\bgh[pousr]_[\da-zA-Z]{30,}|\bgithub_pat_[\w]{30,}|\bsk-(?:proj-|ant-)?[\w-]{25,}|\bAIza[\w-]{33,}|\bAKIA[A-Z0-9]{16}\b)/
for (const [meta, name] of entries) {
  assert(/^100(?:644|755) [a-f0-9]+ 0$/.test(meta) && !unpublishable.test(name), 'Unsafe Git entry: ' + name)
  const info = lstatSync(name)
  assert(info.isFile() && info.size < 20_000_000, 'Unexpected file: ' + name)
  if (binary.test(name)) continue
  const contents = read(name)
  assert(
    !contents.includes('\0') && !secret.test(contents),
    'Check for binary data or credentials in ' + name,
  )
  if (/\.md$/i.test(name)) {
    for (const [, link] of contents.matchAll(/\]\(([^ )]+)(?: [^)]*)?\)/g)) {
      if (/^(?:https?:|mailto:|#)/.test(link)) continue
      const target = posix.normalize(posix.join(posix.dirname(name), decodeURIComponent(link.split('#')[0])))
      assert(files.has(target), 'Missing local link in ' + name + ': ' + link)
    }
  }
}
// Enforce a match with the files actually being checked, including line-ending normalization.
git('diff', '--exit-code', '--quiet', '--')
console.log(
  'Checked Goodhell ' +
    pkg.version +
    ': ' +
    files.size +
    ' source files, dependency origins and documentation links.',
)
