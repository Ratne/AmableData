import base from '@jitl/quickjs-wasmfile-release-sync'
import compiled from '@jitl/quickjs-wasmfile-release-sync/wasm'
import { newVariant, newQuickJSWASMModuleFromVariant } from 'quickjs-emscripten-core'

// Fixed probe program. This endpoint accepts no source or input from a request.
export default {
  async fetch() {
    const wasm = await newQuickJSWASMModuleFromVariant(newVariant(base, { wasmModule: compiled }))
    const context = wasm.newContext()
    try {
      const result = context.evalCode('21 * 2')
      if (result.error) {
        result.error.dispose()
        return new Response('probe failed', { status: 500 })
      }
      return Response.json(result.value.consume(value => context.getNumber(value)))
    } finally {
      context.dispose()
    }
  }
}
