// Stage only program files and the fresh production install, never a running installation.
import { execFileSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'

const root = realpathSync(fileURLToPath(new URL('..', import.meta.url)))
process.chdir(root)
const work = realpathSync(process.argv[2])
assert.equal(dirname(work), join(root, 'test-artifacts'))
assert(/^package-[0-9a-f]{32}$/.test(basename(work)))
const app = join(work, 'Goodhell')
const modules = join(work, 'install', 'node_modules')
for (const p of [app, modules]) assert.equal(realpathSync(p), p)
assert(!readdirSync(app).length)
const tracked = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean)
const include = [
  'package.json',
  'package-lock.json',
  'LICENSE',
  'CHANGELOG.md',
  'THIRD_PARTY_NOTICES.md',
  'README.md',
  'README.en.md',
  'SECURITY.md',
  'CONTRIBUTING.md',
  'src/mentions.mjs',
  'src/avatars.json',
  'src/fonts/NotoColorEmoji-OFL.txt',
  'tools/launch.ps1',
  '启动Goodhell.cmd',
  'tools/get-model.py',
  'tools/get-embedding.mjs',
  'tools/prepare-research.py',
  'tools/research-wheels.txt',
  'tools/ResearchBox.cs',
  'tools/research-lab.mjs',
]
function put(src, dest = src) {
  assert.equal(realpathSync(src), resolve(src))
  assert(lstatSync(src).isFile())
  const out = resolve(app, dest)
  assert(out.startsWith(app + sep))
  mkdirSync(dirname(out), { recursive: true })
  cpSync(src, out, { force: false, errorOnExist: true })
}
for (const name of include) {
  assert(tracked.includes(name), 'Missing source: ' + name)
  put(name)
}
for (const name of tracked) if (/^(server|public|docs|licenses)\//.test(name)) put(name)
for (const name of readdirSync('dist', { recursive: true, withFileTypes: true })) {
  if (name.isDirectory()) continue
  const src = join(name.parentPath, name.name)
  assert(name.isFile() && /\.(?:js|html|css|woff2|png|ico|svg)$/.test(src), 'Unexpected build output: ' + src)
  put(src)
}
put('Goodhell.exe')
for (const name of [
  'LICENSE.txt',
  'NOTICE.txt',
  'Microsoft.Web.WebView2.Core.dll',
  'Microsoft.Web.WebView2.WinForms.dll',
  'WebView2Loader.dll',
])
  put('vendor/WebView2/' + name)
for (const name of ['LICENSE', 'node.exe'])
  put('test-artifacts/portable-node/24.24.0/' + name, 'runtime/node/' + name)

const inventory = []
cpSync(modules, join(app, 'node_modules'), {
  recursive: true,
  force: false,
  errorOnExist: true,
  filter: src => {
    const name = relative(modules, src).replaceAll('\\', '/')
    if (name === '.package-lock.json' || /(^|\/)\.bin($|\/)/.test(name)) return false
    assert(!lstatSync(src).isSymbolicLink(), 'Unexpected link: ' + name)
    if (/^onnxruntime-node\/bin\/napi-v6\/(?!win32(?:\/x64(?:\/|$)|$))/.test(name)) return false
    // Goodhell only runs embeddings on the CPU. No DirectML or shader compiler distribution.
    if (/^onnxruntime-node\/bin\/napi-v6\/win32\/x64\/(?!onnxruntime(?:_binding\.node|\.dll)$)/.test(name))
      return false
    // Vite has already bundled the client. Keep its package metadata, licenses and notices.
    if (/^(?:@fontsource-variable\/noto-sans-sc|react|react-dom|scheduler|lucide-react)\//.test(name))
      return /\/(?:package\.json|license[^/]*|notice[^/]*|copying[^/]*)$/i.test(name)
    // Only the separately installed, source-only sign-in component imports these.
    if (/^(?:openai|proper-lockfile)(?:\/|$)/.test(name)) return false
    // Library declarations and source maps are development-only.
    if (/\.(?:map|d\.[mc]?ts)$/.test(name)) return false
    if (/(^|\/node_modules\/)(@[^/]+\/)?[^/]+\/package\.json$/.test(name)) {
      const pkg = JSON.parse(readFileSync(src, 'utf8'))
      inventory.push([pkg.name, pkg.version, pkg.license || 'see package'].join('  '))
    }
    return true
  },
})
writeFileSync(join(app, 'licenses', 'npm-packages.txt'), inventory.sort().join('\n') + '\n')
for (const file of [
  'dist/index.html',
  'server/main.mjs',
  'node_modules/express/package.json',
  'node_modules/onnxruntime-node/bin/napi-v6/win32/x64/onnxruntime.dll',
])
  assert(existsSync(join(app, file)), file)
for (const file of [
  '.git',
  '.run',
  'data',
  'vendor/siwc',
  'runtime/research',
  'node_modules/openai',
  'node_modules/vite',
  'node_modules/typescript',
  'node_modules/playwright-core',
])
  assert(!existsSync(join(app, file)), file)
console.log('Staged application and ' + inventory.length + ' production packages.')
