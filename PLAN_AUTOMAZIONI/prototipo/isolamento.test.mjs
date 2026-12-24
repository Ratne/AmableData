import test from 'node:test'
import assert from 'node:assert/strict'
import { newQuickJSWASMModule } from 'quickjs-emscripten'

async function run(source) {
  const wasm = await newQuickJSWASMModule()
  const runtime = wasm.newRuntime()
  runtime.setMemoryLimit(16 * 1024 * 1024)
  runtime.setMaxStackSize(256 * 1024)
  let interrupts = 0
  runtime.setInterruptHandler(() => ++interrupts > 20)
  const context = runtime.newContext()
  try {
    const result = context.evalCode(source)
    if (result.error) {
      const error = result.error.consume(handle => context.dump(handle))
      throw new Error(error.message)
    }
    return result.value.consume(handle => context.dump(handle))
  } finally {
    context.dispose()
    runtime.dispose()
  }
}

test('ogni contatto parte da uno stato nuovo', async () => {
  assert.equal(await run('globalThis.previous = "cliente A"'), 'cliente A')
  assert.equal(await run('typeof previous'), 'undefined')
})

test('interrompe il calcolo quando esaurisce il budget', async () => {
  await assert.rejects(run('for (;;) {}'), /interrupted/)
})

test('verifica disponibilità Intl per il catalogo', async t => {
  t.diagnostic('typeof Intl = ' + await run('typeof Intl'))
})
