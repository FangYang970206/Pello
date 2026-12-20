// Directory patterns also prune repository discovery in a non-Git workspace.
export const gitIgnoredDirectories = [
  '.*', 'node_modules', 'dist', 'out', 'build', 'target', 'bin', 'obj',
  'cmake-build-*', 'CMakeFiles', 'Debug', 'Release', 'DerivedData',
  '__pycache__', '*.egg-info', 'tmp', 'temp', 'coverage', 'TestResults'
]

const artifacts = [
  '*.class', '*.jar', '*.war', '*.ear', '*.pyc', '*.pyo', '*.pyd',
  '*.o', '*.obj', '*.a', '*.lib', '*.so', '*.so.*', '*.dylib', '*.dll', '*.exe',
  '*.pdb', '*.ilk', '*.pch', '*.rmeta', '*.rlib', '*.beam', '*.hi', '*.wasm',
  'CMakeCache.txt', 'compile_commands.json', '*.tsbuildinfo', '*.tmp', '*.swp'
]

export const gitUntrackedArguments = [
  'ls-files', '--others', '--exclude-standard', '-z',
  ...gitIgnoredDirectories.map((pattern) => `--exclude=${pattern}/`),
  ...artifacts.map((pattern) => `--exclude=${pattern}`),
  '--', '.'
]

const ignoredDirectory = new RegExp(`^(?:${gitIgnoredDirectories.map(
  (pattern) => pattern.replaceAll('.', '\\.').replaceAll('*', '.*')
).join('|')})$`)

export function isGitIgnoredDirectory(name: string): boolean {
  return ignoredDirectory.test(name)
}
