import fs from 'node:fs'
import { isBuiltin } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const root = fileURLToPath(new URL('../', import.meta.url))
const layers = ['main', 'preload', 'renderer', 'shared']
const sourceExtensions = ['.ts', '.tsx', '.mts', '.cts', '.d.ts', '.d.mts', '.d.cts', '.js', '.jsx', '.mjs', '.cjs']
const typedExtensions = new Map([
  ['.js', ['.ts', '.tsx', '.d.ts']],
  ['.jsx', ['.tsx']],
  ['.mjs', ['.mts', '.d.mts']],
  ['.cjs', ['.cts', '.d.cts']],
])
const entrypoints = new Set(['src/main/index.ts', 'src/preload/index.ts', 'src/renderer/main.tsx'])
const fileCapabilities = new Set(['src/main/project-paths.ts', 'src/main/project-tree.ts', 'src/main/file-content.ts'])
const gitImplementations = new Set(['src/main/git.ts', 'src/main/git-ipc.ts', 'src/main/remote-git.ts'])

export function architectureFiles() {
  const files = new Map()
  function read(directory) {
    for (const entry of fs.readdirSync(path.join(root, directory), { withFileTypes: true })) {
      const file = `${directory}/${entry.name}`
      if (entry.isDirectory()) read(file)
      else if (entry.isFile() && sourceExtensions.includes(path.extname(entry.name))) {
        files.set(file, fs.readFileSync(path.join(root, file), 'utf8'))
      }
    }
  }
  read('src')
  return files
}

function resolveSource(file, specifier, files) {
  const source = specifier.split(/[?#]/, 1)[0]
  const relative = source.startsWith('./') || source.startsWith('../') || source === '.' || source === '..'
  let base
  if (relative) base = path.posix.join(path.posix.dirname(file), source)
  else if (source === '@shared' || source.startsWith('@shared/')) base = path.posix.join('src/shared', source.slice('@shared/'.length))
  if (!base) return undefined
  const extension = path.posix.extname(base)
  const candidates = [
    ...(typedExtensions.get(extension) || []).map((suffix) => base.slice(0, -extension.length) + suffix),
    base,
    ...sourceExtensions.map((suffix) => base + suffix),
    ...sourceExtensions.map((suffix) => `${base}/index${suffix}`),
  ]
  return candidates.find((candidate) => files.has(candidate))
}

function hasRuntimeBindings(bindings) {
  const named = bindings?.elements
  return !named?.length || named.some((binding) => !binding.isTypeOnly)
}

function visitReferences(source, reference) {
  function walk(node) {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause
      const runtime = !clause?.isTypeOnly && (!!clause?.name || hasRuntimeBindings(clause?.namedBindings))
      reference(node.moduleSpecifier, runtime)
    } else if (ts.isExportDeclaration(node)) {
      reference(node.moduleSpecifier, !node.isTypeOnly && hasRuntimeBindings(node.exportClause))
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      reference(node.moduleReference.expression, !node.isTypeOnly)
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      reference(node.argument.literal, false)
    } else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) {
      reference(node.arguments[0], true)
    }
    ts.forEachChild(node, walk)
  }
  walk(source)
}

export function checkArchitecture(files) {
  const errors = []
  const graph = new Map()
  for (const [file, text] of [...files].sort(([a], [b]) => a.localeCompare(b))) {
    const layer = file.split('/')[1]
    if (!layers.includes(layer)) {
      errors.push({ file, line: 1, column: 1, id: 'AWB121', message: '应用源码须位于 main、preload、renderer 或 shared' })
    }
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
    const dependencies = new Map()
    graph.set(file, dependencies)
    visitReferences(source, (reference, runtime) => {
      if (!reference || !ts.isStringLiteralLike(reference)) return
      const { text: specifier } = reference
      const position = source.getLineAndCharacterOfPosition(reference.getStart(source))
      const location = { file, line: position.line + 1, column: position.character + 1 }
      const report = (id, message) => errors.push({ ...location, id, message })
      const executable = runtime && !source.isDeclarationFile
      const target = resolveSource(file, specifier, files)
      if (!target) {
        if (executable && (layer === 'renderer' || layer === 'shared') && (isBuiltin(specifier) || specifier === 'electron' || specifier.startsWith('electron/'))) {
          report('AWB120', `${layer} 不能在运行时加载 ${specifier}。桌面系统能力由主进程或 Preload 提供`)
        }
        return
      }
      const targetLayer = target.split('/')[1]
      if (layer !== targetLayer && targetLayer !== 'shared') {
        report('AWB116', `${layer} 不能直接依赖 ${target}。跨进程操作走 IPC，共用类型放在 shared`)
      } else if (entrypoints.has(target) && file !== target) {
        report('AWB118', `模块不能反向依赖组装入口 ${target}`)
      } else if (fileCapabilities.has(file) && gitImplementations.has(target)) {
        report('AWB119', `文件能力不能依赖 Git 实现 ${target}。Git 可以调用文件能力`)
      }
      if (executable && !/\.d\.[cm]?ts$/.test(target) && !dependencies.has(target)) dependencies.set(target, location)
    })
  }

  const visited = new Set()
  const active = new Map()
  const route = []
  function visit(file) {
    if (visited.has(file)) return
    active.set(file, route.length)
    route.push(file)
    for (const [dependency, location] of graph.get(file)) {
      if (active.has(dependency)) {
        const cycle = [...route.slice(active.get(dependency)), dependency]
        errors.push({ ...location, id: 'AWB117', message: `运行时循环依赖 ${cycle.join(' → ')}` })
      } else visit(dependency)
    }
    route.pop()
    active.delete(file)
    visited.add(file)
  }
  for (const file of graph.keys()) visit(file)
  return errors
}

export function formatArchitectureError({ file, line, column, id, message }) {
  return `${file}:${line}:${column}: ${id} ${message}`
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const errors = checkArchitecture(architectureFiles())
  for (const error of errors) console.error(formatArchitectureError(error))
  if (errors.length) process.exitCode = 1
  else console.log('Architecture lint passed')
}
