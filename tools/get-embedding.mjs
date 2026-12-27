import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
const literature = process.argv[2] === '--literature'
const base = fileURLToPath(
  new URL(literature ? '../runtime/multilingual-e5-small/' : '../runtime/bge-small-zh/', import.meta.url),
)
mkdirSync(base, { recursive: true })
const repo = literature
  ? 'https://huggingface.co/intfloat/multilingual-e5-small/resolve/614241f622f53c4eeff9890bdc4f31cfecc418b3/onnx/'
  : 'https://huggingface.co/Xenova/bge-small-zh-v1.5/resolve/75c43b069aac4d136ba6bc1122f995fedcfd2781/'
for (const [name, size, hash] of literature
  ? [
      ['tokenizer.json', 17082730, '0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39'],
      ['tokenizer_config.json', 443, 'a1d6bc8734a6f635dc158508bef000f8e2e5a759c7d92f984b2c86e5ff53425b'],
      [
        'model_qint8_avx512_vnni.onnx',
        118346824,
        'dd476dd0c2514e9b9be83aeb3853fac0763e0bdf4a71645407587d77c48a2d88',
      ],
    ]
  : [
      ['tokenizer.json', 439125, '48cea5d44424912a6fd1ea647bf4fe50b55ab8b1e5879c3275f80e339e8fae26'],
      ['tokenizer_config.json', 367, 'e6f3b96db926a37d4039995fbf5ad17de158dfb8f6343d607e4dbaad18d75f5a'],
      ['config.json', 716, 'd4193ead3a810fd694fa8a31d7fc72fbaebc0668b603e398734bf2f6538ff42f'],
      [
        'onnx/model_quantized.onnx',
        24010842,
        '15b717c382bcb518ba457b93ea6850ede7f4f1cd8937454aa06972366cd19bcc',
      ],
    ]) {
  const path = join(base, name.split('/').at(-1))
  const read = async () => {
    const r = await fetch(repo + name + '?download=true', { signal: AbortSignal.timeout(180000) })
    if (!r.ok) throw Error(name + ' status ' + r.status)
    return Buffer.from(await r.arrayBuffer())
  }
  const file = existsSync(path) ? readFileSync(path) : await read()
  const digest = createHash('sha256').update(file).digest('hex')
  if (size !== file.length || (hash && digest !== hash))
    throw Error(name + ' verification failed, ' + file.length)
  if (!existsSync(path)) writeFileSync(path, file, { flag: 'wx' })
  console.log(name, file.length, digest)
}
