// Stateless local encoder. Receives text only through its parent's IPC
// channel. No database, chat tools, provider credentials or network calls.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const multi = process.argv[2] === 'e5'
const modelDir = fileURLToPath(
  new URL(multi ? '../runtime/multilingual-e5-small/' : '../runtime/bge-small-zh/', import.meta.url),
)
const file = multi ? 'model_qint8_avx512_vnni.onnx' : 'model_quantized.onnx'
let encoder
async function loadModel() {
  const [{ Tokenizer }, ort] = await Promise.all([
    import('@huggingface/tokenizers'),
    import('onnxruntime-node'),
  ])
  const json = name => JSON.parse(readFileSync(join(modelDir, name), 'utf8'))
  const tokenizer = new Tokenizer(json('tokenizer.json'), json('tokenizer_config.json'))
  const session = await ort.InferenceSession.create(join(modelDir, file), {
    executionProviders: ['cpu'],
    intraOpNumThreads: 2,
    interOpNumThreads: 1,
    executionMode: 'sequential',
  })
  return async (texts, query) => {
    const max = multi ? 512 : 384
    const ids = texts.map(text => {
      const normalized = text.normalize('NFKC')
      const input = multi ? (query ? 'query: ' : 'passage: ') + normalized : normalized.toLowerCase()
      const all = tokenizer.encode(input.slice(0, 2200)).ids
      return all.length <= max ? all : [...all.slice(0, max - 1), all.at(-1)]
    })
    const width = Math.max(...ids.map(x => x.length))
    const batch = ids.length
    const tokens = new BigInt64Array(batch * width)
    if (multi) tokens.fill(1n)
    const masks = new BigInt64Array(batch * width)
    for (const [i, row] of ids.entries()) {
      tokens.set(BigInt64Array.from(row, BigInt), i * width)
      masks.fill(1n, i * width, i * width + row.length)
    }
    const tensor = x => new ort.Tensor('int64', x, [batch, width])
    const output = await session.run({
      input_ids: tensor(tokens),
      attention_mask: tensor(masks),
      token_type_ids: tensor(new BigInt64Array(tokens.length)),
    })
    const { data, dims } = output.last_hidden_state
    const d = dims[2]
    return ids.map((row, i) => {
      const start = i * width * d
      const cls = data.slice(start, start + d)
      if (multi) {
        // E5 uses masked mean pooling followed by L2 normalization. The
        // factor 1/row.length cancels with L2, leaving the normalized sum.
        for (let j = 1; j < row.length; j++) for (let k = 0; k < d; k++) cls[k] += data[start + j * d + k]
      }
      const norm = Math.hypot(...cls)
      if (!Number.isFinite(norm) || norm === 0) throw Error('Invalid embedding')
      return cls.map(n => n / norm)
    })
  }
}

// One small ONNX session for all local searches. Never mix separate requests
// into one padded batch (even across concurrent turns).
let pending = Promise.resolve()
process.on('message', ({ id, texts, query }) => {
  pending = pending.then(async () => {
    try {
      if (!process.connected) return
      encoder ??= loadModel()
      const vectors = await (await encoder)(texts, query)
      if (process.connected) process.send({ id, vectors })
    } catch {
      if (process.connected) process.send({ id, error: true })
    }
  })
})
process.once('disconnect', () => {
  // The process has no persistent state. Avoid native DLL exit waits on Windows
  // even if the owner application is closed unexpectedly.
  if (process.platform === 'win32') process.kill(process.pid, 'SIGKILL')
  else process.exit(0)
})
