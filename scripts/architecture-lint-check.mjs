import assert from 'node:assert/strict'
import { checkArchitecture, formatArchitectureError } from './architecture-lint.mjs'

const cases = [
  {
    name: 'same-layer imports and shared contracts',
    sources: {
      'src/main/index.ts': "import './domain'",
      'src/main/domain/index.ts': "import { value } from '../../shared/values.js'; export { value }",
      'src/shared/values.ts': 'export const value = 1',
      'src/preload/index.ts': "import type { Api } from '../shared/api'; export type { Api }",
      'src/shared/api.ts': 'export interface Api {}',
      'src/renderer/main.tsx': "import * as values from '@shared/values'; export { values }",
    },
    expected: [],
  },
  {
    name: 'main cannot load the renderer',
    sources: {
      'src/main/service.ts': "export * as view from '../renderer/view.js'",
      'src/renderer/view.tsx': 'export const view = null',
    },
    expected: ['AWB116'],
  },
  {
    name: 'renderer cannot dynamically load the preload bridge',
    sources: {
      'src/renderer/hooks.ts': "import('../preload/index.js')",
      'src/preload/index.ts': 'export {}',
    },
    expected: ['AWB116'],
  },
  {
    name: 'preload cannot load main services',
    sources: {
      'src/preload/bridge.ts': "import '../main/project-target.mjs'",
      'src/main/project-target.mts': 'export {}',
    },
    expected: ['AWB116'],
  },
  {
    name: 'shared cannot import process-specific types',
    sources: {
      'src/shared/api.ts': "export { type Internal } from '../main/worker'",
      'src/main/worker.ts': 'export interface Internal {}',
    },
    expected: ['AWB116'],
  },
  {
    name: 'type expressions obey the layer boundary',
    sources: {
      'src/renderer/contract.d.ts': "export type PrivateState = import('../main/store').PrivateState",
      'src/main/store.ts': 'export interface PrivateState {}',
    },
    expected: ['AWB116'],
  },
  {
    name: 'type-only references within a layer do not form runtime cycles',
    sources: {
      'src/shared/a.ts': "export type { B } from './b'; export interface A {}",
      'src/shared/b.ts': "import { type A } from './a'; export interface B extends A {}",
    },
    expected: [],
  },
  {
    name: 'side effects and mixed exports form runtime edges',
    sources: {
      'src/main/a.ts': "import './b'; export const value = 1; export interface Shape {}",
      'src/main/b.ts': "export { type Shape, value } from './a.js'",
    },
    expected: ['AWB117'],
    message: /src\/main\/a\.ts → src\/main\/b\.ts → src\/main\/a\.ts/,
  },
  {
    name: 'a literal dynamic import can close an indirect cycle',
    sources: {
      'src/shared/a.ts': "export * from '@shared/nested'",
      'src/shared/nested/index.ts': "import '../c'",
      'src/shared/c.ts': "void import('../shared/a.ts')",
    },
    expected: ['AWB117'],
    message: /a\.ts → src\/shared\/nested\/index\.ts → src\/shared\/c\.ts → src\/shared\/a\.ts/,
  },
  {
    name: 'the bare shared alias resolves its index',
    sources: {
      'src/shared/value.ts': "import '@shared'",
      'src/shared/index.ts': "export * from './value'",
    },
    expected: ['AWB117'],
  },
  {
    name: 'CommonJS require and TypeScript import-equals participate in the graph',
    sources: {
      'src/main/a.cts': "import b = require('./b.cjs'); export const value = b",
      'src/main/b.cjs': "module.exports = require('./a.cjs')",
    },
    expected: ['AWB117'],
  },
  {
    name: 'a runtime module cannot import itself',
    sources: { 'src/shared/a.ts': "import './a.js'" },
    expected: ['AWB117'],
  },
  {
    name: 'services cannot import the application entrypoint',
    sources: {
      'src/main/task.ts': "import './index.js'",
      'src/main/index.ts': 'export {}',
    },
    expected: ['AWB118'],
  },
  {
    name: 'file capabilities cannot depend on Git implementations',
    sources: {
      'src/main/file-content.ts': "import { gitStatus } from './git'",
      'src/main/git.ts': 'export const gitStatus = () => {}',
    },
    expected: ['AWB119'],
  },
  {
    name: 'Git can depend on file capabilities',
    sources: {
      'src/main/file-content.ts': 'export const readFile = () => {}',
      'src/main/git.ts': "export { readFile } from './file-content'",
    },
    expected: [],
  },
  {
    name: 'renderer helpers cannot load Node built-ins or Electron',
    sources: {
      'src/renderer/hooks.ts': "\n\nimport 'node:fs/promises'; import 'electron/renderer'",
    },
    expected: ['AWB120', 'AWB120'],
    location: 'src/renderer/hooks.ts:3:8',
  },
  {
    name: 'shared runtime has no Node dependency',
    sources: { 'src/shared/rules.ts': "export const platform = require('os')" },
    expected: ['AWB120'],
  },
  {
    name: 'main and preload may use their platform APIs',
    sources: {
      'src/main/service.ts': "import 'node:fs/promises'",
      'src/preload/index.ts': "import { contextBridge } from 'electron'",
      'src/shared/ids.ts': "export type Token = import('node:buffer').Buffer",
    },
    expected: [],
  },
  {
    name: 'application source stays inside one of the four layers',
    sources: { 'src/utility.ts': 'export const value = 1' },
    expected: ['AWB121'],
    location: 'src/utility.ts:1:1',
  },
]

for (const { name, sources, expected, message, location } of cases) {
  const errors = checkArchitecture(new Map(Object.entries(sources)))
  assert.deepEqual(errors.map(({ id }) => id), expected, name)
  if (message) assert.match(errors[0].message, message, name)
  if (location) assert.ok(formatArchitectureError(errors[0]).startsWith(location), name)
}
console.log('Architecture lint cases passed (' + cases.length + ')')
