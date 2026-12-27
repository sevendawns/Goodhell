import { existsSync } from 'node:fs'
import test from 'node:test'

// Keep the offline suite useful on a clean checkout. An installed but
// broken encoder must fail the integration checks, not be marked missing.
const file = new URL('../runtime/bge-small-zh/model_quantized.onnx', import.meta.url)
export function withBge(name, run) {
  return test(name, { skip: existsSync(file) ? false : 'optional BGE · npm run model:semantic' }, run)
}
