import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { createContext, SourceTextModule, SyntheticModule } from 'node:vm'

export async function loadFirmware(entries, mocks, setup = '') {
  const context = createContext()
  const polyfill = new SourceTextModule(setup, { context })
  await polyfill.link(() => {})
  await polyfill.evaluate()
  const modules = new Map()
  function load(name) {
    if (!modules.has(name)) {
      const module = Object.hasOwn(mocks, name)
        ? new SyntheticModule(Object.keys(mocks[name]), function () {
          for (const [key, value] of Object.entries(mocks[name])) this.setExport(key, value)
        }, { context })
        : new SourceTextModule(stripTypeScriptTypes(readFileSync(new URL(`../${name}.ts`, import.meta.url), 'utf8'),
          { mode: 'transform' }), { context, identifier: name })
      modules.set(name, module)
    }
    return modules.get(name)
  }
  const namespaces = []
  for (const entry of entries) {
    const module = load(entry)
    if (module.status === 'unlinked') await module.link(load)
    if (module.status === 'linked') await module.evaluate()
    namespaces.push(module.namespace)
  }
  return namespaces
}
