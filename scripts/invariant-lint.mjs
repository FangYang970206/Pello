import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import postcss from 'postcss'
import { architectureFiles, checkArchitecture, formatArchitectureError } from './architecture-lint.mjs'
import { getCheckSuites } from './check-cases.mjs'

const checkManifest = 'scripts/check-cases.json'
export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export function projectFiles() {
  const files = new Map()
  const readText = (rel) => fs.readFileSync(path.join(root, rel), 'utf8').replaceAll('\r\n', '\n')
  const read = (dir) => {
    for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const rel = `${dir}/${entry.name}`
      if (entry.isDirectory()) read(rel)
      else if (/\.(tsx?|css)$/.test(entry.name)) files.set(rel, readText(rel))
    }
  }
  read('src')
  for (const rel of ['package.json', checkManifest, 'AGENTS.md', 'PERFORMANCE.md', 'scripts/performance-budgets.json', 'scripts/large-project-regression-check.mjs', 'scripts/fixtures/performance-metrics.mjs', 'electron-builder.yml', 'electron.vite.config.ts', 'assets/installer.nsh', 'assets/installer-process.nsh', 'assets/installer-process-fallback.nsh', 'scripts/prepare-nsis-script.cjs', 'src/renderer/index.html']) files.set(rel, readText(rel))
  return files
}

function nodes(node, predicate) {
  const found = []
  if (!node) return found
  const visit = (child) => { if (predicate(child)) found.push(child); ts.forEachChild(child, visit) }
  visit(node)
  return found
}
const called = (node, method) => nodes(node, (item) => ts.isCallExpression(item) &&
  (ts.isPropertyAccessExpression(item.expression) ? item.expression.name.text : item.expression.getText()) === method)
const named = (node, name) => nodes(node, (item) => (ts.isFunctionDeclaration(item) || ts.isMethodDeclaration(item)) && item.name?.getText() === name)[0]
const hasString = (node, value) => nodes(node, (item) => ts.isStringLiteralLike(item) && item.text === value).length > 0
const attr = (node, name) => node.attributes.properties.find((property) => ts.isJsxAttribute(property) && property.name.getText() === name)
const attrText = (node, name) => attr(node, name)?.initializer?.text

export function checkInvariants(files) {
  const errors = []
  const source = (file) => ts.createSourceFile(file, files.get(file) || '', ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const require = (condition, id, file, message) => { if (!condition) errors.push({ id, file, message }) }
  const terminalFile = 'src/renderer/TerminalPane.tsx', terminal = source(terminalFile)
  require(['onData', 'onBinary', 'onResize'].every((name) => called(terminal, name).length), 'AWB001', terminalFile, '终端必须转发普通、二进制输入和尺寸事件')
  const termOptions = nodes(terminal, (node) => ts.isNewExpression(node) && node.expression.getText() === 'Terminal')[0]?.arguments?.[0]
  const property = (name) => termOptions && ts.isObjectLiteralExpression(termOptions) ? termOptions.properties.find((node) => node.name?.getText() === name)?.initializer : null
  require(property('lineHeight')?.getText() === '1' && property('customGlyphs')?.kind === ts.SyntaxKind.TrueKeyword &&
    nodes(terminal, (node) => ts.isNewExpression(node) && node.expression.getText() === 'WebglAddon').length,
  'AWB002', terminalFile, '保留行高 1、自绘线条和图形渲染器')

  const workspaceFile = 'src/renderer/Workspace.tsx', workspace = source(workspaceFile)
  const terms = nodes(workspace, (node) => ts.isVariableDeclaration(node) && node.name.getText() === 'terms')[0]
  const panes = nodes(workspace, (node) => ts.isJsxOpeningElement(node) && attrText(node, 'className') === 'panes')[0]
  let stable = !!panes && !!attr(panes, 'hidden')
  for (let parent = panes?.parent; parent; parent = parent.parent) if (ts.isConditionalExpression(parent) || ts.isBinaryExpression(parent)) stable = false
  require(terms?.initializer?.expression?.expression?.getText() === 'tabs' && stable, 'AWB003', workspaceFile, '全部终端常驻，只按可见性隐藏，不能放进文件/项目条件分支')

  for (const [file, text] of files) {
    if (!file.startsWith('src/renderer/') || !file.endsWith('.tsx')) continue
    const ast = source(file)
    const tags = nodes(ast, (node) => ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node))
    require(!tags.some((node) => ['send', 'kill', 'restart', 'split', 'ctrlc'].includes(attrText(node, 'data-a'))), 'AWB004', file, '不恢复终端进程工具栏')
    if (!/SettingsView|Dialogs/.test(file)) require(!tags.some((node) => node.tagName.getText() === 'kbd'), 'AWB004', file, '工作区不显示快捷键徽标')
    require(!nodes(ast, (node) => ts.isImportDeclaration(node) && /^(node:)?(fs|child_process)$|^electron$/.test(node.moduleSpecifier.text)).length,
      'AWB005', file, 'renderer 只能通过受限 preload API 访问文件和系统')
    require(!text.includes('dangerouslySetInnerHTML'), 'AWB005', file, '文档 HTML 不得在 renderer 执行')
  }

  const ptyFile = 'src/main/pty.ts', pty = source(ptyFile), dispose = named(pty, 'dispose'), finishDispose = named(pty, 'finishDispose'), stopTree = named(pty, 'stopProcessTree'), close = named(pty, 'closeSession')
  const awaited = close && nodes(close, (node) => ts.isAwaitExpression(node) && called(node, 'dispose').length)[0]
  require(dispose && stopTree && hasString(stopTree, 'taskkill') && hasString(stopTree, '/T') && hasString(stopTree, '/F') && awaited &&
    called(close, 'delete').some((call) => call.pos > awaited.end), 'AWB006', ptyFile, '关闭必须等待进程树清理完成后再删除会话')
  require(finishDispose && called(finishDispose, 'then').some((call) => call.expression.getText() === 'this.processExit!.then'),
    'AWB006', ptyFile, 'Windows 关闭必须等待原生 PTY 退出回调，不能只等待 taskkill')
  require(hasString(named(pty, 'write'), 'latin1'), 'AWB007', ptyFile, '二进制鼠标输入必须保留字节，不转换为 UTF-8 文本')
  const mainFile = 'src/main/index.ts', main = source(mainFile)
  const shutdownFile = 'src/main/app-shutdown.ts', shutdown = source(shutdownFile)
  const quit = named(shutdown, 'quit'), drain = named(shutdown, 'drain')
  const windowClose = called(shutdown, 'on').find((call) => call.arguments[0]?.text === 'close' && called(call, 'quit').length)
  const cleanup = called(quit, 'drain')[0]
  require(windowClose && called(main, 'attach').some((call) => call.expression.getText() === 'shutdown.attach') &&
    cleanup && quit.getText().includes('if (this.closing || !this.approve(window)) return') &&
    called(quit, 'finally').some((call) => called(call, 'destroy').length) &&
    called(quit, 'destroy').every((call) => call.pos > cleanup.pos) &&
    called(drain, 'closeTasks').length && called(main, 'closeAllSessions').length, 'AWB008', shutdownFile, '窗口销毁前完成会话清理；取消退出不清理进程')
  const machineFile = 'src/main/machine-ipc.ts', machines = source(machineFile)
  const resourceIpcFile = 'src/main/resource-ipc.ts', resourceIpc = source(resourceIpcFile)
  const menusFile = 'src/main/workbench-menus.ts', menus = source(menusFile)
  const terminalIpcFile = 'src/main/terminal-ipc.ts'
  const projectSearchFile = 'src/main/project-search.ts'
  const hostsWrite = nodes(machines, (node) => ts.isBinaryExpression(node) && node.left.getText() === 'draft.hosts')[0]
  require(hostsWrite && called(hostsWrite, 'rememberPassword').length && called(hostsWrite, 'publicHost').length, 'AWB009', machineFile, '密码加密保存，普通配置与 IPC 数据使用脱敏 Host')

  const typesFile = 'src/shared/types.ts', types = source(typesFile)
  const presets = nodes(types, (node) => ts.isVariableDeclaration(node) && node.name.getText() === 'PRESETS')[0]
  const ids = presets ? nodes(presets, (node) => ts.isPropertyAssignment(node) && node.name.getText() === 'id').map((node) => node.initializer.text).sort() : []
  require(JSON.stringify(ids) === JSON.stringify(['claude', 'codex', 'omp', 'opencode', 'pi']), 'AWB010', typesFile, '内置预设仅 claude/codex/opencode/pi/omp')
  const gitFile = 'src/main/git.ts', git = source(gitFile)
  const treeFile = 'src/main/project-tree.ts', tree = named(source(treeFile), 'fileTree')
  const contentFile = 'src/main/file-content.ts', content = source(contentFile), write = named(content, 'writeFile')
  require(tree && !called(tree, 'fileTree').length && !/(-Recurse|-maxdepth|MAX_TREE|depth\s*>)/.test(tree.getText()), 'AWB011', treeFile, '文件树必须逐层加载，不能以深度或全局数量静默截断')
  const versionChecks = write ? nodes(write, (node) => ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken && node.right.getText() === 'version' && called(node.left, 'versionOf').length) : []
  require(write && called(write, 'cleanRelative').length && called(write, 'localPath').length && versionChecks.length >= 2 && called(write, 'rename').length &&
    called(write, 'run').some((call) => call.arguments.length === 3), 'AWB012', contentFile, '保存须真实路径校验、版本检查、原子替换；远程载荷走 stdin')
  const rightFile = 'src/renderer/RightPanel.tsx', right = source(rightFile)
  const separator = nodes(right, (node) => ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)).find((node) => attrText(node, 'role') === 'separator')
  require(separator && ['onPointerDown', 'onPointerMove', 'onKeyDown'].every((name) => attr(separator, name)), 'AWB013', rightFile, '保留文件侧栏的鼠标与键盘调宽')
  const documentFile = 'src/renderer/documents.ts', documents = source(documentFile)
  const app = source('src/renderer/App.tsx')
  const documentLifecycleFile = 'src/renderer/useDocumentLifecycle.ts', documentLifecycle = source(documentLifecycleFile)
  const save = named(documentLifecycle, 'saveDocument'), refresh = named(documentLifecycle, 'refreshDocument')
  const preservesHistory = save && called(save, 'putDocument').some((call) => {
    const value = call.arguments[1]
    return value && ts.isObjectLiteralExpression(value) && value.properties.some((prop) => ts.isSpreadAssignment(prop) && prop.expression.getText() === 'latest') &&
      value.properties.some((prop) => ts.isSpreadAssignment(prop) && prop.expression.getText() === 'saved')
  })
  require(named(documents, 'recordChange') && named(documents, 'undoDocument') && named(documents, 'fileText')?.getText().includes('\\ufeff') && preservesHistory,
    'AWB014', documentFile, '草稿层保留撤销重做历史、BOM 和换行；保存合并历史，不能重建草稿')
  const ssh = source('src/main/ssh.ts'), connect = named(ssh, 'connectPasswordHost')
  require(connect && nodes(connect, (node) => ts.isPropertyAssignment(node) && node.name.getText() === 'hostVerifier').length && hasString(connect, 'sha256'),
    'AWB020', 'src/main/ssh.ts', '密码认证必须校验并固定主机指纹')
  const remoteGit = files.get('src/main/remote-git.ts') || ''
  require(remoteGit.includes('--no-optional-locks') && remoteGit.includes('diff.autoRefreshIndex=false') && remoteGit.includes('os.setuid(owner)') && remoteGit.includes("'sudo','-n','-H','-u'"),
    'AWB092', 'src/main/remote-git.ts', '远程 Git 只读操作不刷新索引，跨用户写入须以仓库所有者执行')
  require(hasString(named(ssh, 'remoteCommand'), 'ProxyCommand=false') && hasString(named(ssh, 'remoteCommand'), '-S') && called(named(ssh, 'openRemoteStream'), 'remoteCommand').length && files.get('src/main/terminal-context-shell.ts')?.includes('ControlPersist=no') && files.get('src/main/terminal-context.ts')?.includes('this.token'),
    'AWB093', 'src/main/ssh.ts', '终端 SSH 跟随须复用已认证连接、校验会话报告且禁止失败后重新连接')
  const recommendations = files.get('src/renderer/SkillRecommendations.tsx') || ''
  require(recommendations.includes('SKILL_REPOSITORIES.map(') && recommendations.includes('window.awb.openSkillRecommendation(id)') && !recommendations.includes('importSkills') && files.get('package.json')?.includes('scripts/skill-discovery-ui-check.mjs'),
    'AWB094', 'src/renderer/SkillRecommendations.tsx', 'Skill 推荐使用固定仓库入口并由主进程打开浏览器，导入仍使用独立的添加入口')
  require(recommendations.includes('name="github"') && recommendations.includes('{owner}') && recommendations.includes('{item.description}'),
    'AWB094', 'src/renderer/SkillRecommendations.tsx', 'Skill 推荐卡片显示 GitHub 图标、维护者和简介')
  require(called(named(app, 'saveFile'), 'saveDocument').some((call) => call.arguments[0]?.getText() === 'fileTarget(tab)') &&
    called(save, 'gitWrite').some((call) => call.arguments[0]?.getText() === 'target'),
    'AWB095', 'src/renderer/App.tsx', '文件保存必须绑定打开时的终端目标，不能使用后来切换的机器或目录')
  const recommendationHandler = files.get(resourceIpcFile)?.split("ipcMain.handle('resources:open-recommendation'")[1]?.split('ipcMain.handle(')[0] || ''
  require(recommendationHandler.includes('SKILL_REPOSITORIES.find((entry) => entry.id === id)') && recommendationHandler.includes('if (!item) throw') && recommendationHandler.includes('shell.openExternal(`https://github.com/${item.repository}`)'),
    'AWB096', resourceIpcFile, '只允许在系统浏览器打开固定的 GitHub 推荐仓库')
  const preview = source('src/main/preview.ts')
  require(called(preview, 'listen').some((call) => call.arguments[1]?.text === '127.0.0.1') && called(preview, 'readAsset').length &&
    called(preview, 'openExternal').every((call) => call.arguments[0]?.getText() === 'url'), 'AWB021', 'src/main/preview.ts', '浏览器预览限本机、项目资源与受控 URL')
  require(called(save, 'isSaving').some((call) => call.arguments[0]?.getText() === 'key') &&
    called(named(documentLifecycle, 'isSaving'), 'has').some((call) => call.expression.getText() === 'saving.current.has' && call.arguments[0]?.getText() === 'key') &&
    ['add', 'delete'].every((method) => called(save, method).some((call) => call.expression.getText() === 'saving.current.' + method && call.arguments[0]?.getText() === 'key')),
  'AWB022', documentLifecycleFile, '按文件串行保存，写入期间的新草稿与保存失败状态必须保留')
  const markdown = source('src/renderer/MarkdownEditor.tsx')
  require(nodes(markdown, (node) => ts.isNewExpression(node) && node.expression.getText() === 'Plugin').length &&
    nodes(markdown, (node) => ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken && node.operand.getText() === 'interacted.current').length,
    'AWB023', 'src/renderer/MarkdownEditor.tsx', '同步捕获富文本变更；打开文档不能触发重写')
  const openHtml = named(preview, 'openHtmlPreview')
  require(openHtml && nodes(openHtml, (node) => ts.isRegularExpressionLiteral(node) && node.text.includes('html?')).length && called(openHtml, 'previewUrl').length,
    'AWB024', 'src/main/preview.ts', '浏览器入口必须验证 HTML 扩展名并使用受控预览 URL')
  const delay = nodes(documents, (node) => ts.isVariableDeclaration(node) && node.name.getText() === 'AUTO_SAVE_DELAY')[0]
  require(delay?.initializer && Number(delay.initializer.getText().replaceAll('_', '')) === 120000,
    'AWB025', documentFile, '自动保存按文件防抖 2 分钟')
  const filePane = source('src/renderer/FilePane.tsx')
  require(files.get('src/renderer/FilePane.tsx')?.includes('Array.from({ length: lineCount }') && files.get('src/renderer/FilePane.tsx')?.includes(".join('\\n'), [lineCount]") &&
    files.get('src/renderer/styles/workbench.css')?.includes('text-align:right;white-space:pre;user-select:none'), 'AWB100', 'src/renderer/FilePane.tsx', '源码行号保留完整行数并按行数缓存文本，不为每行挂载 DOM')
  const iframe = nodes(filePane, (node) => ts.isJsxSelfClosingElement(node) && node.tagName.getText() === 'iframe')[0]
  require(iframe && attrText(iframe, 'sandbox') === 'allow-scripts' && called(filePane, 'documentMenu').length,
    'AWB026', 'src/renderer/FilePane.tsx', '内嵌 HTML 保留 sandbox 隔离与右键源码入口')
  const resourcesFile = 'src/renderer/ResourceSettings.tsx', resources = source(resourcesFile)
  const resourceRow = nodes(resources, (node) => ts.isJsxOpeningElement(node) && attrText(node, 'className') === 'srow resource-item')[0]?.parent
  require(resourceRow && ts.isJsxElement(resourceRow) && !resourceRow.children.some((child) => /item\.(path|description|transport)/.test(child.getText())) && called(resources, 'resourceToggle').length,
    'AWB027', resourcesFile, '资源列表保持名称、详情与真实配置开关，路径和说明放入详情')
  const resourceDialogFile = 'src/renderer/ResourceDialog.tsx', resourceDialog = source(resourceDialogFile)
  require(called(resourceDialog, 'showModal').length && nodes(resourceDialog, (node) => ts.isJsxOpeningElement(node) && node.tagName.getText() === 'dialog' && attr(node, 'onCancel') && attr(node, 'onPointerUp')).length,
    'AWB028', resourceDialogFile, '资源配置弹窗必须约束焦点、处理 Esc 与详情遮罩关闭')
  require(called(resourceDialog, 'positionSettingsDialog').length && called(named(source('src/renderer/Dialogs.tsx'), 'Frame'), 'positionSettingsDialog').length,
    'AWB028', resourceDialogFile, '资源弹窗与设置内执行器、机器表单共用内容区定位')
  const resourceMain = source('src/main/resources.ts')
  require(called(named(resourceMain, 'skillDirectory'), 'listed').length && called(resourceIpc, 'trashItem').some((call) => called(call, 'skillDirectory').some((check) => check.arguments.at(-1)?.kind === ts.SyntaxKind.TrueKeyword)),
    'AWB033', resourceIpcFile, 'Skill 删除必须在主进程校验实际发现目录并移入系统回收站')
  require(called(terminal, 'load').some((call) => call.expression.getText() === 'document.fonts.load') && nodes(terminal, (node) => ts.isBinaryExpression(node) && node.left.getText() === 'term.options.fontFamily').length,
    'AWB029', terminalFile, '字体加载后更新现有终端字体，不能重建会话')
  require(iframe && attr(iframe, 'key')?.initializer?.getText() === '{preview.url}' && files.get('src/renderer/FilePane.tsx')?.includes('preview.content === document.draft'),
    'AWB030', 'src/renderer/FilePane.tsx', 'HTML 框架必须匹配当前草稿，并按预览 URL 更新')
  const platform = source('src/main/platform.ts')
  require(named(platform, 'bashRc')?.getText().includes('. "$HOME/.bashrc"') && called(named(platform, 'remoteBootstrap'), 'bashRc').length,
    'AWB031', 'src/main/platform.ts', '本地和远程托管 Bash 必须先加载用户环境，再安装工作台提示标记')
  require(['runPasswordCommand', 'passwordTerminal'].every((name) => {
    const decoders = called(named(ssh, name), 'setEncoding').filter((call) => call.arguments[0]?.text === 'utf8')
    return ['stream.setEncoding', 'stream.stderr.setEncoding'].every((method) => decoders.some((call) => call.expression.getText() === method))
  }), 'AWB032', 'src/main/ssh.ts', 'SSH 命令及终端的 stdout/stderr 必须分别连续解码 UTF-8')

  const cssFiles = ['src/renderer/styles/workbench.css', 'src/renderer/styles/extra.css']
  require(workspace.text.includes('tabWorkspace(tab) === layoutKey') && app.text.includes('tabWorkspace(tab) === scope') &&
    named(app, 'openedDocument')?.getText().includes('sessionTabs.filter'), 'AWB034', workspaceFile, '终端、文件和 Diff 标签按会话显示，打开文件仅定位当前会话的标签')
  require(files.get('src/renderer/styles/extra.css')?.includes('animation:terminal-spin .85s linear infinite') && files.get('src/renderer/terminal-state.ts')?.includes("tab.state === 'running' && !tab.inputReady"), 'AWB035', 'src/renderer/styles/extra.css', '只有执行中的终端旋转，等待输入时停止')
  require(files.get(ptyFile)?.includes('this.programStatus.push(chunk)') && files.get(ptyFile)?.includes("this.phase === 'prompt' || this.programWaiting"), 'AWB036', ptyFile, 'Agent 状态接入原生协议，不能只根据 CLI 进程存在或输出静默推断运行')
  require(named(pty, 'beginCommand')?.getText().includes('this.programWaiting = !!this.activeAgent') && named(pty, 'write')?.getText().includes('this.programWaiting = !!this.activeAgent'),
    'AWB097', ptyFile, '未收到可靠活动报告的 Agent 默认可用，仅由原生事件切换运行状态')
  require(files.get('src/main/remote-read.ts')?.includes('pending.get(key)') && files.get('src/main/remote-read.ts')?.includes('remoteReadProgram(this.target.platform)') && files.get('src/main/remote-read.ts')?.includes('remoteReadRelay(remoteCommand(host, program))') &&
    files.get('src/main/remote-read-program.ts')?.includes('os.O_NOFOLLOW') && files.get('src/main/remote-read-program.ts')?.includes('ReparsePoint') && called(named(content, 'readRemote'), 'readRemoteBytes').length &&
    called(named(content, 'readAsset'), 'readRemoteBytes').length && files.get('src/main/terminal-context.ts')?.includes('notifyRouteClosed(item.host.id, item.route)') && files.get('src/main/remote-read.ts')?.includes('onTerminalRouteClosed(closeRemoteReaders)'),
    'AWB098', 'src/main/remote-read.ts', '远程读取复用认证、合并请求、二进制传输，保留路径边界并随 SSH 层级退出清理')
  require(files.get('src/main/preview.ts')?.includes('takeAsset(project.target, rel,') && files.get('src/renderer/MediaPreview.tsx')?.includes('attempt ? undefined : assetToken') &&
    files.get('src/main/asset-snapshots.ts')?.includes('value.identity !== readTargetKey(target)') && files.get('src/main/preview.ts')?.includes('${projectId}:${readTargetKey(target)}'), 'AWB099', 'src/main/preview.ts', '媒体预览复用绑定实际目标的短期快照，重试重新读取')
  require(!named(pty, 'write')?.getText().includes('this.programWaiting = false') && files.get(ptyFile)?.includes("report.protocol === 'progress' && this.nativeStatus") && files.get(ptyFile)?.includes("PI_PROGRAM_STATUS: '1'"), 'AWB039', ptyFile, '回车不能伪造请求状态，原生程序状态优先于任务栏进度，Pi 显式开启原生报告')
  require(files.get('src/renderer/terminal-layout.ts')?.includes('tiles.length >= 4') && files.get('src/renderer/terminal-layout.ts')?.includes('tile.x + tile.width > 2') && files.get('src/renderer/ProjectSidebar.tsx')?.includes("term.state === 'running'") && files.get('src/renderer/ProjectSidebar.tsx')?.includes('activeAgentKind(term)'), 'AWB040', workspaceFile, '终端最多显示四个象限，Agents 排除纯 Shell 和已退出进程')
  require(files.get('src/main/temporary-sessions.ts')?.includes('path.isAbsolute(configured)') && files.get('src/main/temporary-sessions.ts')?.includes('const id = randomUUID()') && files.get('src/main/temporary-sessions.ts')?.includes("path.join(directory, 'AGENTS.md')") && files.get('src/main/temporary-sessions.ts')?.includes("flag: 'wx'"), 'AWB041', 'src/main/temporary-sessions.ts', '临时目录必须绝对化，在随机 UUID 目录独占创建 AGENTS.md')
  const terminalSource = source(terminalFile)
  const restoreScroll = named(terminalSource, 'restoreScroll')
  require(files.get(workspaceFile)?.includes('visible={workspaceVisible && visible}') && files.get('src/renderer/App.tsx')?.includes("workspaceVisible={route === 'work'}") &&
    called(named(terminalSource, 'captureScroll'), 'registerMarker').length && called(restoreScroll, 'scrollToLine').length &&
    called(restoreScroll, 'scrollToBottom').length && called(terminalSource, 'captureScroll').length >= 2 &&
    called(terminalSource, 'restoreScroll').length && called(terminalSource, 'useLayoutEffect').length,
  'AWB042', terminalFile, '终端隐藏和重排前记录历史内容位置，恢复时保留滚动锚点或跟随底部，不重建实例')
  const openFile = named(app, 'openFile')
  require(openFile && called(openFile, 'uid').length && !called(openFile, 'setDocuments').length && !openFile.getText().includes('pinned') && !files.get(workspaceFile)?.includes('tab.preview'), 'AWB043', 'src/renderer/App.tsx', '单击文件创建或定位独立标签，不能复用预览标签或删除其他文件的草稿')
  require(files.get('src/renderer/styles/markdown.css')?.includes('.markdown-outline{position:absolute;') && files.get('src/renderer/MarkdownEditor.tsx')?.includes('data-compact={compact}') && !files.get('src/renderer/ProjectSidebar.tsx')?.includes('onCreateEntry') && files.get('src/renderer/ProjectSidebar.tsx')?.includes("if (action === 'reveal' || action === 'copy-full') onProjectAction(project.id, action)"), 'AWB044', 'src/renderer/MarkdownEditor.tsx', '目录悬浮正文左侧且适配窄内容区；项目菜单仅提供项目操作，文件创建留在文件树')
  require(markdown.getText().includes('view.nodeDOM(position)') && !/\bnode\.id\s*=/.test(markdown.getText()) && files.get('src/renderer/markdown-code-layout.ts')?.includes("'--pello-code-height'") && files.get('src/renderer/styles/markdown.css')?.includes('height:var(--pello-code-height,auto)') && files.get('src/renderer/styles/markdown.css')?.includes('.cm-activeLine{background:transparent}'), 'AWB045', 'src/renderer/MarkdownEditor.tsx', '目录从编辑器模型定位，不能改写 DOM ID；代码虚拟化保留高度，代码行底色一致')
  require(files.get('src/renderer/terms.ts')?.includes('await prependTermHistory(id, text)') && called(app, 'prepareTerminalHistory').length && called(app, 'scheduleTerminalHistoryReplay').length && called(app, 'replayTerminalHistory').length && files.get('src/renderer/App.tsx')?.includes('if (existingId)') && files.get('src/renderer/App.tsx')?.includes('无法恢复会话') && files.get('src/renderer/terms.ts')?.includes('window.awb.terminalHistory(id)'),
    'AWB050', 'src/renderer/App.tsx', '启动恢复须回放终端历史；本机或远程恢复失败保留会话、提示错误并提供重新连接')
  require(files.get('src/main/terminal-history.ts')?.includes('export function saveTerminalHistory') && files.get('src/renderer/terms.ts')?.includes('window.awb.saveTerminalHistory(id, text)') && files.get('src/main/index.ts')?.includes('pruneTerminalHistory(Object.values(db().sessions)') && files.get(terminalIpcFile)?.includes('deleteTerminalHistory(id)'),
    'AWB051', 'src/main/terminal-history.ts', '终端输出按会话持久化，启动清理失效记录，显式关闭标签时删除对应历史')
  require(files.get(projectSearchFile)?.includes("if (!node.name.startsWith('.')) pending.push(node.path)") && files.get('src/renderer/FileSearchSettings.tsx')?.includes('以 . 开头的文件夹始终跳过'),
    'AWB052', projectSearchFile, '文件搜索始终跳过以点开头的目录，并在设置中说明')
  const rightPanelModes = files.get('src/renderer/RightPanel.tsx') || ''
  require(rightPanelModes.includes('mode-cluster seg plain-seg') && rightPanelModes.includes('data-a="file-search"') && rightPanelModes.includes('<Icon name="search"') && rightPanelModes.includes('data-a="rmode" data-id="snippets"') && rightPanelModes.includes("} else if (mode === 'snippets') {") && !/>\s*文件\s*<\/button>/.test(rightPanelModes) && !rightPanelModes.includes("{mode === 'files' ? <button") && !rightPanelModes.includes('files.length ? <span className="c">') && files.get('src/renderer/icons.tsx')?.includes('changes: \'M15 18a3 3 0 1 0 6 0'),
    'AWB053', 'src/renderer/RightPanel.tsx', '文件、变更、内容搜索和常用文本使用同级的无边框图标入口；变更图标不显示数量')
  const snippetTree = files.get('src/renderer/TerminalSnippets.tsx') || ''
  const snippetMenu = called(menus, 'handle').find((call) => call.arguments[0]?.text === 'terminal-library:menu')
  require(snippetTree.includes('window.awb.terminalLibraryMenu(') && snippetTree.includes('terminalLibraryChildren(entries)') && snippetTree.includes('onDragStart=') && snippetTree.includes('onDrop={drop}') && !snippetTree.includes('snippet-toolbar') && !snippetTree.includes('<Icon name="plus"') && snippetMenu && !hasString(snippetMenu, 'move'),
    'AWB112', 'src/renderer/TerminalSnippets.tsx', '常用文本以可折叠分类树显示，保留原生右键菜单，移动仅通过拖拽，无工具栏或行内加号')
  require(rightPanelModes.includes('<InlineNameForm operation="create"') && !rightPanelModes.includes('CreateEntryDialog') && snippetTree.includes('<InlineNameForm') && snippetTree.includes('else onOpen(entry)') && snippetTree.includes('onClick={() => onPaste(entry.text)}') && !snippetTree.includes('onDoubleClick=') && app.text.includes('onOpenSnippet={openSnippet}'),
    'AWB113', 'src/renderer/RightPanel.tsx', '文件及常用文本在树中行内新建，文本条目打开文档，粘贴使用行尾发送按钮')
  require(!main.text.includes('Menu.buildFromTemplate(') && files.get('src/main/native-context-menu.ts')?.includes('Menu.buildFromTemplate(items).popup(') &&
    ['RightPanel', 'ProjectSidebar', 'TerminalContextMenu', 'WorkspaceTabs', 'Dialogs', 'SettingsView'].every((name) => files.get(`src/renderer/${name}.tsx`)?.includes('<MenuSurface')) &&
    files.get('src/renderer/ResourceItemMenu.tsx')?.includes('<DropdownMenu.Content className="menu-surface ') &&
    files.get('src/renderer/MenuSurface.tsx')?.includes('<RovingFocus.Root') &&
    files.get('src/renderer/useAnchoredMenu.ts')?.includes('mountMenuPopover(') && files.get('src/renderer/TerminalContextMenu.tsx')?.includes('mountMenuPopover('),
    'AWB114', 'src/renderer/MenuSurface.tsx', '应用原生右键菜单统一由主进程模块弹出，渲染端菜单和列表共用顶层外观及键盘交互')
  require(files.get('src/renderer/ProjectSidebar.tsx')?.includes('Number(!!b.project.pinned) - Number(!!a.project.pinned)') && hasString(menus, '取消置顶') && hasString(menus, '置顶项目') && files.get('src/main/store.ts')?.includes('project.pinned === true'),
    'AWB054', 'src/renderer/ProjectSidebar.tsx', '置顶项目排在最前、可从项目菜单切换并在重启后保留')
  require(files.get('src/main/pty.ts')?.includes('windowsDescendants(roots)') && files.get('src/main/pty.ts')?.includes('session.disposeRoot()') && files.get('src/main/pty.ts')?.includes('proc.kill()'),
    'AWB055', 'src/main/pty.ts', '退出时先按进程快照叶子优先结束子孙，再串行结束根进程并等待原生退出，避免 taskkill 与 ConPTY 并发析构')
  const diagramRenderer = files.get('src/main/diagram-renderer.ts') || ''
  const sidebarText = files.get('src/renderer/ProjectSidebar.tsx') || ''
  require(!sidebarText.includes('<Icon name="more"') && sidebarText.includes("onMenu('agents-filter')") && sidebarText.includes('window.awb.sidebarMenu(') && sidebarText.includes('isContextMenuKey(event)') && files.get('src/renderer/menu-interaction.ts')?.includes("event.shiftKey && event.key === 'F10'") && !sidebarText.includes('<Icon name="folder" className="s" />') && files.get('src/shared/locales/en.ts')?.includes('"临时会话": "TempSessions"'),
    'AWB064', 'src/renderer/ProjectSidebar.tsx', '侧栏无三个点，项目、会话及 Agents 菜单保留右键和键盘入口；临时分组无文件夹图标且英文为 TempSessions')
  require(diagramRenderer.includes('show: false') && diagramRenderer.includes('sandbox: true') && diagramRenderer.includes('nodeIntegration: false') && diagramRenderer.includes('source.length > 100_000') && diagramRenderer.includes('cancelDiagramRenderer') && files.get('src/renderer/diagram-renderer.ts')?.includes("securityLevel: 'strict'") && !files.get('src/renderer/diagram-preview.ts')?.includes("import('mermaid')") && files.get('src/main/index.ts')?.includes('disposeDiagramRenderer()'), 'AWB046', 'src/main/diagram-renderer.ts', 'Mermaid 在独立隐藏沙箱渲染，限制输入与缓存，关闭时清理；不得阻塞工作台渲染线程')
  const declarations = (selector) => {
    const values = new Map()
    for (const file of cssFiles) postcss.parse(files.get(file) || '').walkRules((rule) => {
      if (rule.selector === selector) rule.walkDecls((decl) => values.set(decl.prop, decl.value))
    })
    return values
  }
  const host = declarations('.termhost'), frame = declarations('.termframe')
  require(host.get('overflow') === 'clip', 'AWB047', cssFiles[1], '终端外框禁止程序滚动，防止中文输入法显示光标时横移裁掉内容')
  require(files.get(ptyFile)?.includes("PI_HARDWARE_CURSOR: '1'"), 'AWB048', ptyFile, 'Windows 使用 Pi 原生硬件光标定位输入法，不能让拼音固定在最右侧')
  require(called(main, 'windowsTaskbarIcon').length && files.get('src/main/app-icon.ts')?.includes("createHash('sha256')"), 'AWB049', mainFile, 'Windows 原生窗口与任务栏使用内容寻址的图标路径，避免旧路径缓存')
  require(![...host].some(([key, value]) => key.startsWith('padding') && !/^0(?:px)?$/.test(value)) && frame.get('position') === 'absolute' && !frame.has('padding'),
    'AWB015', cssFiles[1], 'fit 父节点无 padding，终端边距由外框 inset 提供')
  require(declarations('.tabs').get('flex')?.startsWith('0 ') && declarations('.tabtools').get('align-self') === 'flex-end' && declarations('.tabtools').get('margin-bottom') === '0',
    'AWB016', cssFiles[0], '加号紧贴标签并底部对齐')
  require(declarations('.dot.terminal-status.busy').get('background') === 'var(--amber)' && declarations('.dot.terminal-status.ready').get('background') === 'var(--green)',
    'AWB017', cssFiles[0], '运行黄点、可输入绿点，不与连接状态混用')
  const scripts = JSON.parse(files.get('package.json') || '{}').scripts || {}
  const checkSuites = getCheckSuites(JSON.parse(files.get(checkManifest)))
  // Resolve suite entries from the inspected files so negative cases can
  // remove a command or its manifest entry and still trigger the rule.
  for (const [name, command] of Object.entries(scripts)) {
    const suite = /^node scripts\/check-suite\.mjs(?: (\w+))?$/.exec(command)
    if (suite) scripts[name] = (checkSuites[suite[1] ?? 'all'] ?? []).map((entry) => `node scripts/${entry}.mjs`).join(' && ')
  }
  require(nodes(named(source('src/main/project-transfers.ts'), 'startRemoteUpload'), (node) => ts.isPropertyAssignment(node) && node.name.getText() === 'automatic' && node.initializer.getText() === '!keepBoth').length && called(source('src/main/remote-file.ts'), 'publishRemoteStage').length,
    'AWB037', 'src/main/project-transfers.ts', '远程上传默认自动覆盖，同名目录经临时上传完成后整体替换')
  const uploadFile = 'src/renderer/UploadStatus.tsx', upload = source(uploadFile)
  const uploadTags = nodes(upload, (node) => ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node))
  require(!nodes(upload, (node) => ts.isPropertyAccessExpression(node) && ['task.current', 'task.destination', 'task.overallBytes', 'task.overallTotal'].includes(node.getText())).length && !uploadTags.some((node) => node.tagName.getText() === 'progress') && hasString(upload, '上传中') && hasString(upload, '上传成功') && called(upload, 'transferCancel').length &&
    nodes(upload, (node) => ts.isVariableDeclaration(node) && node.name.getText() === 'TRANSFER_SUCCESS_DURATION' && node.initializer?.getText() === '2000').length &&
    called(source('src/renderer/useTransferFeedback.ts'), 'setTimeout').some((call) => call.arguments[1]?.getText() === 'TRANSFER_SUCCESS_DURATION') && named(upload, 'transferSucceeded')?.getText().includes('!task.warnings?.length') && called(named(upload, 'transferSucceeded'), 'every').length,
  'AWB038', uploadFile, '上传只显示状态与取消，全部成功且无警告才在 2 秒后移除，不能恢复路径或进度明细')
  require(declarations('.tree-drop-hint').get('position') === 'absolute' && declarations('.tree-drop-hint').get('pointer-events') === 'none' && source('src/renderer/RightPanel.tsx').text.includes('transfers.filter(transferNeedsAttention)') && hasString(upload, '详情') && hasString(upload, '关闭传输提示') && !named(upload, 'transferSucceeded')?.getText().includes("task.direction === 'upload'") && scripts['check:files']?.includes('scripts/transfer-feedback-check.mjs') && scripts['check:files']?.includes('scripts/download-replace-check.mjs'),
    'AWB102', uploadFile, '拖放提示不改变列表布局或命中，传输失败聚合并按需展开详情，上传下载成功均自动关闭，保留实际回归')
  require(uploadTags.some((node) => node.tagName.getText() === 'FileOperationDialog') && hasString(upload, '传输详情') && hasString(upload, 'transfer-error-details') && !hasString(upload, 'transfer-details') && hasString(upload, 'dialog'),
    'AWB104', uploadFile, '传输错误详情使用居中模态弹窗与关闭、焦点恢复，不在右下角提示内展开')
  require(['review', 'windows-icon', 'shell-profile', 'terminal', 'terminal-shutdown', 'session-restore', 'ssh-password', 'remote-terminal', 'render', 'workspace', 'multi-repo', 'program-status', 'sidebar', 'editor', 'design', 'appearance', 'resources', 'resource-import', 'resource-import-ui', 'opencode-mcp', 'host-management', 'directory-browser', 'autosave', 'resources-ui', 'resource-dialog', 'html-preview', 'local-shells'].every((name) => scripts.check?.includes(`scripts/${name}-check.mjs`)) && scripts['check:shells']?.includes('scripts/local-shells-check.mjs'),
    'AWB018', 'package.json', '保留已有行为回归入口，不能删检查来绕过失败')
  require(files.get('AGENTS.md')?.includes('npm run lint') && files.get('AGENTS.md')?.includes('npm run check'), 'AWB019', 'AGENTS.md', '项目规则必须注明静态与行为验证入口')
  require(scripts['check:files']?.includes('scripts/upload-replace-check.mjs') && scripts['check:files']?.includes('scripts/upload-status-check.mjs'), 'AWB018', 'package.json', '保留上传整体替换、草稿和简洁状态的实际行为回归')
  require(scripts.check?.includes('scripts/reading-workspace-check.mjs') && scripts.check?.includes('scripts/terminal-layout-check.mjs'), 'AWB018', 'package.json', '保留文档高亮、导航、图表与临时会话、分栏、状态和侧栏行为回归')
  require(scripts.check?.includes('scripts/document-performance-check.mjs'), 'AWB018', 'package.json', '保留大文档编辑、目录跳转、代码虚拟化高度和图表进程隔离回归')
  require(scripts.check?.includes('scripts/terminal-input-check.mjs'), 'AWB018', 'package.json', '保留输入法组合、确认、取消和终端几何稳定性回归')
  require(files.get('src/renderer/SplitDiffEditor.tsx')?.includes("revertControls: 'a-to-b'") && files.get('src/renderer/SplitDiffEditor.tsx')?.includes('target.scrollDOM.scrollTop = source.scrollDOM.scrollTop') && files.get('src/renderer/SplitDiffEditor.tsx')?.includes('target.scrollDOM.scrollLeft = source.scrollDOM.scrollLeft') && files.get('src/renderer/SplitDiffEditor.tsx')?.includes('setPointerCapture(event.pointerId)') && scripts.check?.includes('scripts/diff-editor-check.mjs'),
    'AWB056', 'src/renderer/SplitDiffEditor.tsx', '并排差异支持双侧编辑、双轴滚动联动、分块还原和可拖动分隔线，保留行为用例')
  require(files.get('src/main/agent-resume.ts')?.includes('--session-dir ${directory} --continue') && files.get('src/main/pty.ts')?.includes('createCodexThread(this.cwd') && files.get('src/main/terminal-history.ts')?.includes('await handle.write(batch, written, batch.length - written, null)') && files.get('src/main/terminal-history.ts')?.includes('chunk.subarray(written)') && files.get('src/main/pty.ts')?.includes('await flushTerminalRecording(id)') && files.get('src/main/pty.ts')?.includes('Promise.allSettled([flushTerminalRecording()])') && files.get(terminalIpcFile)?.includes('await flushTerminalRecording(id)') && !files.get('src/main/terminal-history.ts')?.includes('MAX_BYTES') && scripts.check?.includes('scripts/agent-resume-check.mjs'),
    'AWB057', 'src/main/agent-resume.ts', 'Agent 恢复绑定终端原生会话，不回退到项目最近会话；终端记录不静默截断')
  require(files.get('src/renderer/terms.ts')?.includes('serializer.serialize({ scrollback: 0 })') && files.get(mainFile)?.includes('new AppShutdown(() => win, flushRendererHistory,') && drain.getText().includes('await this.flushHistory(window)'),
    'AWB058', 'src/renderer/terms.ts', '历史回放保留当前终端画面和光标；退出等待渲染队列快照落盘')
  require(files.get('src/main/legacy-agent-session.ts')?.includes('other.candidate.id !== candidate.id') && files.get('src/main/legacy-agent-session.ts')?.includes('size === 1') && files.get('src/main/pty.ts')?.includes('if (!match) throw new Error'),
    'AWB059', 'src/main/legacy-agent-session.ts', '旧记录只能按独有消息绑定原生对话，不猜测最近会话或静默创建空白对话')
  const sidebar = files.get('src/renderer/ProjectSidebar.tsx') || ''
  const temporarySessions = files.get('src/main/temporary-sessions.ts') || ''
  require(sidebar.includes('projects.filter((project) => !project.temporary &&') && sidebar.includes('projects.filter((project) => project.temporary &&') && sidebar.includes('className="temporary-group"') && sidebar.includes('data-a="temporary-toggle"') && sidebar.includes('props.onNewTemporary()') && temporarySessions.includes('path.join(base, directoryName)') && temporarySessions.includes('const directoryName = name || id'),
    'AWB060', 'src/renderer/ProjectSidebar.tsx', '临时会话独立归组并保留各自工作目录；新增终端沿用会话目录')
  require(files.get('src/main/store.ts')?.includes("language: settings.language === 'en' ? 'en' : 'zh-CN'") && called(main, 'saveSettings').length && files.get('src/renderer/App.tsx')?.includes('useSyncExternalStore(subscribeLanguage, getLanguage)') && !files.get('src/renderer/App.tsx')?.includes('key={language}') && files.get('src/shared/i18n.ts')?.includes('String(values[Number(index)])') && !called(named(source('src/shared/i18n.ts'), 't'), 't').length && scripts.check?.includes('scripts/i18n-check.mjs'),
    'AWB061', 'src/shared/i18n.ts', '中英文配置持久化，共享翻译保留插值，切换不重建工作区并保留行为回归')
  require(files.get('src/main/index.ts')?.startsWith("import './app-paths'") && files.get('src/main/app-paths.ts')?.includes("path.join(installationDirectory, 'data')") && files.get('src/main/app-paths.ts')?.includes("app.setPath('sessionData', dataDirectory)") && files.get('src/main/data-directory.ts')?.includes('fs.renameSync(staged, directory)') && files.get('assets/installer.nsh')?.includes('${AndIf} $R1 != "data"') && files.get('assets/installer.nsh')?.includes('${AndIf} $R1 != "pello.config.json"'),
    'AWB062', 'src/main/app-paths.ts', '启动前配置安装目录数据及缓存，完整迁移并在升级和卸载时保留')
  require(files.get('src/main/app-updates.ts')?.includes('driver.autoDownload = false') && files.get('src/main/app-updates.ts')?.includes('driver.autoInstallOnAppQuit = false') && files.get('src/main/app-updates.ts')?.includes('driver.installDirectory = installationDirectory') && files.get(mainFile)?.includes("'app:update-install': () => appUpdates.install(() => shutdown.prepareUpdate())") && called(named(shutdown, 'prepareUpdate'), 'drain').length && files.get('electron-builder.yml')?.includes('provider: github') && scripts.check?.includes('scripts/app-update-check.mjs'),
    'AWB063', 'src/main/app-updates.ts', '下载由工作台更新流程调度，用户主动安装，安装前复用关闭流程')
  const installerProcesses = files.get('assets/installer-process.nsh') || ''
  require(installerProcesses.includes('ExecutablePath -eq $$env:PELLO_INSTALLER_APP_EXE') && !installerProcesses.includes('StartsWith(') &&
    installerProcesses.includes('if (@(Get-CimInstance') && installerProcesses.includes('SetEnvironmentVariableW') &&
    installerProcesses.includes('installer-process-fallback.nsh') && !installerProcesses.includes('taskkill') &&
    files.get('assets/installer-process-fallback.nsh')?.includes('QueryFullProcessImageNameW') &&
    files.get('assets/installer-process-fallback.nsh')?.includes('StrCmp $R7 "$INSTDIR\\${APP_EXECUTABLE_FILENAME}" 0 pello_process_next') &&
    files.get('assets/installer.nsh')?.includes('installer-process.nsh') && files.get('assets/installer.nsh')?.includes('!cd "${PELLO_INSTALL_UTIL_DIR}"') &&
    files.get('scripts/prepare-nsis-script.cjs')?.includes('StrCpy $uninstallerFileName "$uninstallerFileNameTemp"') &&
    files.get('scripts/prepare-nsis-script.cjs')?.includes('"${UNINSTALLER_OUT_FILE}"') &&
    scripts['check:installation']?.includes('scripts/nsis-update-check.mjs') && scripts['check:upgrade:deep']?.includes('scripts/update-upgrade-check.mjs'),
    'AWB091', 'assets/installer-process.nsh', '安装进程检查匹配实际应用并正确计数，兼容旧版卸载器，保留真实安装及原版升级回归')
  require(files.get('src/main/store.ts')?.includes('autoCheckUpdates: asBool(settings.autoCheckUpdates, true)') &&
    files.get('src/main/store.ts')?.includes('autoDownloadUpdates: asBool(settings.autoDownloadUpdates, true)') &&
    files.get(mainFile)?.includes('automaticUpdates.setEnabled(next.settings.autoCheckUpdates)') &&
    files.get(mainFile)?.includes('automaticUpdates.setEnabled(db().settings.autoCheckUpdates)') &&
    files.get(mainFile)?.includes('return autoCheckUpdates && autoDownloadUpdates') &&
    files.get('src/main/update-scheduler.ts')?.includes('this.timers.clearTimeout(this.startup)') &&
    files.get('src/main/update-scheduler.ts')?.includes('this.timers.clearInterval(this.interval)') &&
    files.get('src/renderer/App.tsx')?.includes('<SidebarUpdate onError=') &&
    !files.get('src/renderer/App.tsx')?.includes('<AppUpdate') &&
    files.get('src/renderer/AppUpdate.tsx')?.includes('if (!canInstallUpdate(state) && state.phase !== \'installing\') return null') &&
    files.get('src/renderer/SettingsView.tsx')?.includes('<AppUpdate settings={settings} onSettings={onSettings} />'),
    'AWB064', 'src/renderer/AppUpdate.tsx', '自动检测和下载默认开启且可关闭，通用保留手动操作，侧栏仅提供已下载版本的安装入口')
  const controlsCss = files.get('src/renderer/styles/workbench.css') || ''
  require(!files.get('src/renderer/App.tsx')?.includes('className="newp"') && !files.get('src/renderer/Workspace.tsx')?.includes('data-a="newproj"') && sidebar.includes('data-a="newproj"') && sidebar.includes('props.onNewProject()') && controlsCss.includes('.proj:has(:focus-visible) .project-add') && controlsCss.includes('.sidebar-add,.sidebar-machine-filter{opacity:0;pointer-events:none}') && controlsCss.includes('.sidebar-section-heading:hover :is(.sidebar-add,.sidebar-machine-filter)') && controlsCss.includes('.sidebar-section-heading:has(:focus-visible) :is(.sidebar-add,.sidebar-machine-filter)') && controlsCss.includes('.tabtools [data-a=newterm]{opacity:1;pointer-events:auto}') && !controlsCss.includes('.sidebar-add,.tabtools [data-a=newterm]{opacity:0') && scripts.check?.includes('scripts/ui-affordance-check.mjs'),
    'AWB065', 'src/renderer/ProjectSidebar.tsx', '项目标题统一添加项目；侧栏筛选与加号按行悬停和键盘焦点显示，终端加号常驻，保留行为回归')
  require(files.get('src/main/store.ts')?.includes("theme: 'light'") && files.get('src/renderer/index.html')?.includes('data-theme="light"') && controlsCss.includes('font:calc(var(--fs,13px) * var(--content-zoom,1))/1.7 var(--mono)') && files.get('src/renderer/icons.tsx')?.includes("['more', 'folder', 'folder-open', 'github'].includes(name)") && files.get('src/renderer/icons.tsx')?.includes("fill={filled ? 'currentColor' : undefined}"),
    'AWB066', 'src/main/store.ts', '默认浅色，Diff 双栏实时沿用终端字号，更多菜单使用实心图标')
  const sidebarCss = files.get('src/renderer/styles/extra.css') || ''
  require(sidebar.includes('sidebar-heading-label') && sidebar.includes('sidebar-disclosure') && hasString(source('src/renderer/ProjectSidebar.tsx'), '最近') && sidebar.includes("collapsed[project.id] ? 'folder' : 'folder-open'") && sidebarCss.includes('.sidebar-section-heading > [aria-expanded=true] .sidebar-disclosure { opacity:0; }') && sidebarCss.includes('.sidebar-disclosure { flex:none; pointer-events:none; }') && !sidebarCss.includes('white-space:nowrap; padding-right:34px;'),
    'AWB067', 'src/renderer/ProjectSidebar.tsx', '折叠箭头紧邻分组文字，展开时按悬停与焦点显示、折叠常驻；加号不受折叠影响')
  const media = files.get('src/renderer/MediaPreview.tsx') || ''
  require(media.includes('doc.destroy()') && media.includes('checkOfficePackage(bytes') &&
    files.get('src/renderer/SheetPreview.tsx')?.includes('worker.terminate()') &&
    files.get('src/main/preview.ts')?.includes('withLocalPlayback(project.target, rel') &&
    scripts.check?.includes('scripts/office-preview-check.mjs'),
    'AWB116', 'src/renderer/MediaPreview.tsx', '表格与幻灯片预览释放资源，本机音视频分段读取校验项目边界并保留行为回归')
  require(files.get('src/renderer/FilePane.tsx')?.includes('<MediaPreview') && media.includes('task?.destroy()') && files.get('electron.vite.config.ts')?.includes('bundled-pdf-assets') && scripts.check?.includes('scripts/media-preview-check.mjs'),
    'AWB068', 'src/renderer/MediaPreview.tsx', '媒体在文件标签中预览，PDF 资源离线分发，离开时释放任务并保留行为回归')
  const picker = files.get('src/renderer/DirectoryBrowser.tsx') || ''
  require(picker.includes('<ResourceDialog') && picker.includes('onDoubleClick=') && files.get('src/renderer/Dialogs.tsx')?.includes("if (document.querySelector('dialog[open]')) {") && scripts.check?.includes('scripts/directory-browser-check.mjs'),
    'AWB069', 'src/renderer/DirectoryBrowser.tsx', '远程目录浏览使用独立模态窗口，双击进入，外层焦点约束让位给选择器')
  require(media.includes('usePreviewWheel(viewport') && media.includes('target.scrollTop + target.clientHeight') && files.get('src/renderer/usePreviewWheel.ts')?.includes('passive: false') && files.get('src/renderer/FilePane.tsx')?.includes('useContentZoom()') && files.get('src/renderer/DiffPane.tsx')?.includes('useContentZoom()') && scripts.check?.includes('scripts/preview-wheel-check.mjs'),
    'AWB070', 'src/renderer/usePreviewWheel.ts', 'PDF 滚轮在页面边缘翻页，媒体、文件及 Diff 支持局部 Ctrl+滚轮缩放并保留行为回归')
  const search = files.get('src/renderer/DocumentSearch.tsx') || ''
  const workspaceText = files.get(workspaceFile) || ''
  const groupTabs = files.get('src/renderer/WorkspaceTabs.tsx') || ''
  require(groupTabs.includes('last.getBoundingClientRect().right - first.getBoundingClientRect().left') && !groupTabs.includes('kid.offsetWidth') && groupTabs.includes('parseFloat(padding.paddingRight)') && scripts.check?.includes('scripts/input-regression-check.mjs'),
    'AWB088', 'src/renderer/WorkspaceTabs.tsx', '标签溢出使用连续边界的浮点宽度并扣除内边距，避免取整累加引起加号与下拉按钮反复跳动')
  require(/if \(key === 'v'\)\s*\{[\s\S]*?ev\.preventDefault\(\)[\s\S]*?term\.paste\(text\)/.test(files.get(terminalFile) || ''),
    'AWB089', terminalFile, '终端手动处理键盘粘贴时必须取消浏览器默认粘贴，避免一次操作向 PTY 写入两份内容')
  const markdownCss = files.get('src/renderer/styles/markdown.css') || ''
  require(markdownCss.includes('.cm-focused .cm-selectionBackground{background:var(--accent-soft)!important}') && markdownCss.includes('.cm-content ::selection{background:transparent;color:var(--text)}'),
    'AWB090', 'src/renderer/styles/markdown.css', 'Markdown 代码选区使用主题半透明背景，关闭叠加的原生背景并使用清晰的主题正文色')
  require(groupTabs.includes('useAnchoredMenu(menu && overflow') && groupTabs.includes("el.addEventListener('wheel', wheel, { passive: false })") && groupTabs.includes('event.ctrlKey || event.metaKey || event.altKey || renaming') && groupTabs.includes('role="listbox"') && declarations('.menu-surface[popover]').get('position') === 'fixed' && scripts.check?.includes('scripts/tab-navigation-check.mjs'),
    'AWB081', 'src/renderer/WorkspaceTabs.tsx', '标签滚轮切换只影响当前栏，全部标签列表锚定箭头并复用外侧关闭与键盘导航，保留行为回归')
  require(workspaceText.includes('[...terms, ...htmlTabs, ...mine.filter') && workspaceText.includes('documents[key]') && workspaceText.includes('diffs[key]') && workspaceText.includes('onBaseline(tab.id, text)') && workspaceText.includes('reconcileGroups(') && workspaceText.includes('tabs={group.tabs.map((id) => tabById.get(id)!)}') && groupTabs.includes('tabs.map((tab)') && !workspaceText.includes('pane-caption') && declarations('.panes').get('display') === 'grid' && search.includes("closest('.pane:not(.focus)')") && files.get(menusFile)?.includes('...layoutMenuItems(options.layout, resolve)') && scripts.check?.includes('scripts/workspace-split-check.mjs') && scripts.check?.includes('scripts/editor-groups-check.mjs'),
    'AWB077', workspaceFile, '终端、文件与 Diff 统一分栏，按内容管理草稿与比较基准，查找只接管当前栏并保留混合分栏回归')
  require(files.get('src/renderer/MarkdownEditor.tsx')?.includes('revealSearchRect(scroller') && scripts.check?.includes('scripts/search-navigation-check.mjs'),
    'AWB072', 'src/renderer/MarkdownEditor.tsx', '查找和上下导航定位实际匹配文字，使用所属视口并保留长文档及虚拟代码块回归')
  require(search.includes('useDocumentSearch') && search.includes('event.isComposing') && sidebarCss.includes('.document-search { position: absolute;') && sidebarCss.includes('.editor-surface { position: relative;') && files.get('src/renderer/MarkdownEditor.tsx')?.includes('tr.insertText(value, position(match.from)') && files.get('src/renderer/SettingsView.tsx')?.includes("'Ctrl F'") && !media.includes('正在加载预览') && !files.get('src/renderer/FilePane.tsx')?.includes('正在加载预览') && scripts.check?.includes('scripts/document-search-check.mjs'),
    'AWB071', 'src/renderer/DocumentSearch.tsx', '搜索替换悬浮在编辑器内且保留行为回归，Markdown 通过模型替换，快捷键列入设置，预览不显示加载文字')
  const containers = postcss.parse(sidebarCss).nodes.filter((node) => node.type === 'atrule' && node.name === 'container')
  const contentSearch = files.get('src/main/content-search.ts') || ''
  const localSearch = files.get('src/main/local-content-search.ts') || ''
  const localSearchAst = source('src/main/local-content-search.ts')
  require(called(named(localSearchAst, 'scanFiles'), 'readSync').length && !called(named(localSearchAst, 'localContentSearch'), 'readSync').length && called(named(localSearchAst, 'scanFiles'), 'open').some((call) => call.expression.getText() === 'fs.promises.open') && !called(named(localSearchAst, 'scanFiles'), 'openSync').length && nodes(localSearchAst, (node) => ts.isBinaryExpression(node) && node.left.getText() === 'paths.length' && node.operatorToken.kind === ts.SyntaxKind.LessThanToken && node.right.getText() === '8').length && files.get('src/main/git.ts')?.includes('resolvedRoot ?? await fs.promises.realpath(target.cwd)') && files.get('scripts/large-project-regression-check.mjs')?.includes('assert.equal(rootResolutions, 1') && scripts['check:performance']?.includes('scripts/content-search-worker-check.mjs'),
    'AWB103', 'src/main/local-content-search.ts', '有界异步打开文件，读取留在可终止 Worker，减少共享线程池排队；根目录每轮只解析一次且逐文件校验边界')
  require(contentSearch.includes('class ContentSearch') && contentSearch.includes('this.controller.abort()') && localSearch.includes('fs.realpathSync.native(full) !== full') && localSearch.includes('fs.constants.O_NOFOLLOW') && localSearch.includes("!entry.name.startsWith('.')") && files.get('src/main/content-search-scripts.ts')?.includes('os.O_NOFOLLOW') && files.get('src/renderer/RightPanel.tsx')?.includes('file-name-search') && files.get('src/renderer/RightPanel.tsx')?.includes('project-search-options') && !files.get('src/renderer/RightPanel.tsx')?.includes('project-search-modes') && files.get('src/renderer/ContentSearchResults.tsx')?.includes('contentSearchCancel(id)') && files.get('src/renderer/FilePane.tsx')?.includes('field.setSelectionRange(match.from, match.to)') && files.get('AGENTS.md')?.includes('项目搜索') && scripts.check?.includes('scripts/content-search-check.mjs'),
    'AWB074', 'src/main/content-search.ts', '文件页常驻名称搜索，内容搜索独立并提供框内选项；沿用边界、取消与定位回归')
  require(files.get('src/main/content-search.ts')?.includes('remoteSearch : localContentSearch') && files.get('src/main/local-content-search.ts')?.includes('new Worker(') && files.get('src/main/local-content-search.ts')?.includes('}, 500)') && files.get('src/main/local-content-search.ts')?.includes('worker.terminate()') && files.get('src/renderer/App.tsx')?.includes('onSearchKey') && files.get('src/renderer/App.tsx')?.includes('event.isComposing') && files.get('src/renderer/SettingsView.tsx')?.includes("'Ctrl E'") && files.get('src/renderer/SettingsView.tsx')?.includes("'Ctrl Shift F'"),
    'AWB075', 'src/main/local-content-search.ts', '磁盘扫描与正则在可终止 Worker 中限时执行，两个项目搜索快捷键同步列入设置并跳过输入法组合')
  const filenameScanFile = 'src/main/remote-filename-search.ts'
  const filenameScan = named(source(filenameScanFile), 'remoteFileNameSearch')
  require(called(named(source('src/main/project-search.ts'), 'searchNames'), 'remoteFileNameSearch').length === 1 &&
    called(filenameScan, 'openRemoteStream').length === 1 &&
    called(filenameScan, 'write').some((call) => call.expression.getText() === 'stream.stdin.write') &&
    files.get(filenameScanFile)?.includes('os.O_NOFOLLOW') &&
    files.get(filenameScanFile)?.includes('[IO.FileAttributes]::ReparsePoint') &&
    scripts['check:performance']?.includes('scripts/remote-filename-search-check.mjs'),
    'AWB115', filenameScanFile, '远端名称搜索使用单次 SSH 流，经 stdin 传入查询，保持链接边界并接入性能回归')
  const resultView = files.get('src/renderer/ContentSearchResults.tsx') || ''
  require(!resultView.includes('content-search-count') && !resultView.includes('content-search-line') && !resultView.includes('state.skipped ?') && !resultView.includes('分布于') && declarations('.file-name-search .tx').get('height') === '24px' && declarations('.project-search-input input').get('height') === '24px' && declarations('.content-search-hit').get('font') === 'inherit' && declarations('.content-search-hit mark').get('font') === 'inherit' && !declarations('.content-search-hit mark').has('font-weight'),
    'AWB076', 'src/renderer/ContentSearchResults.tsx', '搜索输入框保持紧凑，结果不显示跳过统计、文件分布、行号或文件内匹配数')
  require(declarations('.editor-surface').get('container') === 'editor / inline-size' && /width:\s*clamp\([^;]*cqi/.test(sidebarCss) && containers.some((node) => node.params.startsWith('editor ')) && containers.some((node) => node.params.startsWith('media ')) && declarations('.media-zoom').get('flex-wrap') === 'wrap' && files.get('AGENTS.md')?.includes('日常自适应检查'),
    'AWB073', 'src/renderer/styles/extra.css', '搜索按实际编辑区宽度收窄，媒体工具栏允许换行，窄容器检查纳入日常开发约定')
  const temporaryDialog = files.get('src/renderer/TemporarySessionDialog.tsx') || ''
  require(temporarySessions.includes('remoteTemporarySessionsDirectories') && temporarySessions.includes('host: hostId') && temporarySessions.includes('validateEntryName(name, host.platform)') && files.get('src/main/temporary-session-remote.ts')?.includes('stream.stdin.end(JSON.stringify(') && temporaryDialog.includes('<DirectoryBrowser hostId={hostId}') && temporaryDialog.includes('value={directoryName}') && scripts.check?.includes('scripts/temporary-sessions-check.mjs'),
    'AWB078', 'src/main/temporary-sessions.ts', '在临时会话首个弹窗输入工作目录名称，按目标机器校验，远程路径与内容走 stdin 并保留 SSH 行为回归')
  const rows = files.get('src/renderer/VirtualFileRows.tsx') || ''
  require(rows.includes('items.length > 300') && rows.includes('data-virtual-count') && rows.includes("event.key === 'End'") && rows.includes("event.key === 'Tab'") && files.get('src/renderer/RightPanel.tsx')?.includes('<VirtualFileRows') && scripts.check?.includes('scripts/large-project-regression-check.mjs') && scripts['check:performance']?.includes('scripts/large-project-regression-check.mjs'),
    'AWB079', 'src/renderer/VirtualFileRows.tsx', '大量变更和文件结果按视口渲染，完整结果可滚动和键盘访问，并保留大项目回归')
  const performance = JSON.parse(files.get('scripts/performance-budgets.json') || '{}')
  require(files.get('src/renderer/App.tsx')?.includes("if (!project || route !== 'work' || !right) return") && files.get('src/renderer/App.tsx')?.includes('route, right, rmode, gitTick') && files.get('src/main/resource-scopes.ts')?.includes('manager.listAsync([target]') && ['scripts/hotspot-performance-check.mjs', 'scripts/hotspot-ui-check.mjs', 'scripts/background-work-check.mjs'].every((entry) => scripts['check:performance']?.includes(entry)) && performance.hotspots?.limits.skillsGapMs <= 100 && performance.hotspotUi?.limits.savePaintMs === performance.regression?.limits.savePaintMs,
    'AWB101', 'src/renderer/App.tsx', '收起文件面板停止轮询，展开立即刷新；大资源列表让出事件循环，保留完整性与性能门限回归')
  require(checkSuites.performance.every((name) => scripts.check?.includes(`scripts/${name}.mjs`)) && scripts['check:performance']?.includes('scripts/performance-budget-check.mjs') && scripts['bench:large-project']?.includes('--enforce-budget') &&
    ['regression', 'github'].every((suite) => ['filenameMs', 'contentMs', 'mainThreadGapMs', 'savePaintMs', 'renderedGitRows'].every((metric) => Number.isFinite(performance[suite]?.limits?.[metric]) && performance[suite].limits[metric] > 0)) &&
    files.get('scripts/large-project-regression-check.mjs')?.includes('finishPerformance(metrics,') && files.get('scripts/fixtures/performance-metrics.mjs')?.includes('budget.requiredChecks') && files.get('AGENTS.md')?.includes('性能度量') && files.get('PERFORMANCE.md')?.includes('npm run check:performance'),
    'AWB080', 'scripts/performance-budgets.json', '性能预算、完成性检查、反例和度量入口必须接入项目检查，调整门限须附证据')
  const closeShortcut = called(main, 'on').find((call) => call.arguments[0]?.text === 'before-input-event' && hasString(call, 'app:close-tab'))
  require(closeShortcut && called(closeShortcut, 'preventDefault').length && closeShortcut.getText().includes('!input.isAutoRepeat') &&
    called(named(app, 'onAppKey'), 'requestClose').some((call) => call.arguments[1]?.kind === ts.SyntaxKind.TrueKeyword) &&
    scripts.check?.includes('scripts/terminal-close-shortcut-check.mjs'),
    'AWB082', mainFile, 'Ctrl+W 在原生菜单之前拦截并转交当前标签确认，长按不关闭窗口，保留原生按键回归')
  const diffPane = source('src/renderer/DiffPane.tsx')
  const diffActions = nodes(diffPane, (node) => ts.isJsxElement(node) && attrText(node.openingElement, 'className') === 'diff-actions')[0]
  const actionButtons = diffActions && nodes(diffActions, (node) => ts.isJsxElement(node) && ['button', 'RadioGroup.Item'].includes(node.openingElement.tagName.getText()))
  require(actionButtons?.length === 3 && actionButtons.every((node) => attr(node.openingElement, 'aria-label') && attr(node.openingElement, 'title') && nodes(node, (child) => ts.isJsxSelfClosingElement(child) && child.tagName.getText() === 'Icon').length),
    'AWB083', 'src/renderer/DiffPane.tsx', 'Diff 保存、视图与放弃操作使用带无障碍名称和提示的图标')
  require(called(named(pty, 'testExecutor'), 'spawn').some((call) => call.expression.getText() === 'session.spawn') &&
    called(named(pty, 'agentCommand'), 'effectiveExecutor').length && called(named(pty, 'write'), 'submittedCustomAgent').length &&
    called(named(pty, 'spawn'), 'customResumeCommand').length && called(named(pty, 'closeAllSessionsNow'), 'prepareShutdown').length && scripts['check:custom-agent']?.includes('scripts/custom-agent-check.mjs'),
    'AWB084', 'src/main/pty.ts', '自定义执行器按机器解析、复用实际终端启动测试、识别手动启动并按原生 ID 续接，保留行为回归')
  const templates = source('src/main/executor-templates.ts')
  require(called(named(templates, 'bindTemplate'), 'checkCompatibility').length &&
    named(templates, 'bindTemplate')?.getText().includes('template.hostId !== hostId') &&
    called(machines, 'pruneTemplateBindings').length && called(source('src/main/executor-ipc.ts'), 'pruneTemplateBindings').length &&
    files.get('src/main/resource-scopes.ts')?.includes('JSON.stringify([context.host.id, identity])') &&
    files.get('src/main/remote-resources.ts')?.includes("guard?.()\n          stream.stdin.end('1\\n')") &&
    scripts['check:executor-templates']?.includes('scripts/executor-templates-check.mjs'),
    'AWB109', 'src/main/executor-templates.ts', '模板绑定校验机器与原生格式，删除时清理关联，分发按机器和真实路径去重并在发布前复核')
  require(called(named(pty, 'closeSession'), 'enqueueTerminalClose').length && called(named(pty, 'closeAllSessions'), 'enqueueTerminalClose').length &&
    named(pty, 'enqueueTerminalClose')?.getText().includes('terminalCloseQueue.then(close)') && scripts.check?.includes('scripts/terminal-disposal-check.mjs'),
    'AWB105', 'src/main/pty.ts', 'Windows 标签、会话、项目与窗口关闭共用串行原生终端清理队列，失败不阻断后续清理')
  const terminalSearch = files.get('src/renderer/TerminalSearch.tsx') || ''
  require(terminalSearch.includes("from '@xterm/addon-search'") && terminalSearch.includes('<TerminalContextMenu') &&
    !terminalSearch.includes('decorations:') && !files.get('src/renderer/TerminalHighlights.tsx')?.includes('.select(') &&
    files.get('src/renderer/TerminalContextMenu.tsx')?.includes('terminal-color-ball') &&
    terminalSearch.includes('event.stopPropagation(); show()') && terminalSearch.includes('term.paste(text)') &&
    files.get(workspaceFile)?.includes("tab.type !== 'term' && !event.defaultPrevented") && scripts.check?.includes('scripts/terminal-search-check.mjs'),
    'AWB085', 'src/renderer/TerminalSearch.tsx', '终端文字菜单提供高亮色球，绘制不抢占选区，保留括号粘贴、搜索及标签分栏回归')
  const terminalMouseFile = 'src/renderer/terminal-mouse.ts'
  const mouse = named(source(terminalMouseFile), 'installTerminalMouse')
  const mouseListeners = called(mouse, 'addEventListener')
  require(called(source('src/renderer/TerminalSearch.tsx'), 'installTerminalMouse').length &&
    mouseListeners.some((call) => call.arguments[0]?.text === 'mouseup' && called(call, 'getSelection').length && called(call, 'writeText').length) &&
    mouseListeners.some((call) => call.arguments[0]?.text === 'mousemove' && called(call, 'hasSelection').length && called(call, 'stopImmediatePropagation').length),
    'AWB085', terminalMouseFile, '终端鼠标选区在松手时复制，保留全鼠标追踪下的选区')
  const rightPanel = files.get('src/renderer/RightPanel.tsx') || ''
  require(rightPanel.includes('data-a="git-view"') && rightPanel.includes('data-a="git-refresh"') &&
    !rightPanel.includes('<span>git status</span>') && !rightPanel.includes('repository-discovery') && files.get('src/renderer/GitChangeRows.tsx')?.includes('<VirtualFileRows') && scripts.check?.includes('scripts/git-about-check.mjs'),
    'AWB086', 'src/renderer/RightPanel.tsx', 'Git 变更共用图标切换平铺与树状，最右刷新，不恢复旧说明行，保留虚拟列表与回归')
  require(files.get('src/renderer/DiffPane.tsx')?.includes('<Icon name="revert" />') &&
    files.get('src/renderer/GitChangeRows.tsx')?.includes('data-a="git-row-more"') &&
    rightPanel.includes('widthFor: gitMenuWidth') && rightPanel.includes('onRevertChanges(project.id, menuPaths)') &&
    rightPanel.includes('onIgnoreChange(project.id,') && called(named(git, 'appendGitIgnore'), 'writeFile').length &&
    named(git, 'applyGitIgnore')?.getText().includes("'--cached', '--ignore-unmatch'") && scripts.check?.includes('scripts/multi-repo-check.mjs'),
    'AWB111', 'src/renderer/RightPanel.tsx', 'Diff 统一还原图标，Git 变更使用紧凑的行尾菜单，忽略规则经版本校验保存并移除索引条目')
  require(files.get('src/renderer/SettingsView.tsx')?.includes("id: 'about'") && files.get('src/renderer/SettingsView.tsx')?.includes("section !== 'about' ? <header className=\"settings-page-heading\">") && files.get('src/renderer/AboutView.tsx')?.includes('window.awb.meta()') &&
    files.get('src/shared/app-info.ts')?.includes("'zh-CN': '方阳', en: 'FangYang'") && !files.get('src/renderer/styles/extra.css')?.includes('about-nav') &&
    files.get(mainFile)?.includes('version: app.getVersion()') && files.get(mainFile)?.includes('shell.openExternal(APP_HOMEPAGE)') && files.get('src/renderer/styles/extra.css')?.includes('.about-eye, .git-scanning { animation: none; }'),
    'AWB087', 'src/renderer/AboutView.tsx', '关于页展示真实版本和品牌，固定主页经主进程打开，眨眼尊重减少动态效果')
  const publicationFile = 'src/main/file-publication.ts'
  const moveHandler = named(source(publicationFile), 'move')?.getText() || ''
  require(moveHandler.includes('await this.guardReplacement(') && moveHandler.includes('answer.response !== 1') && moveHandler.includes('replaceTreeMove(target, source, next.path, fromVersion, toVersion)') &&
    rightPanel.includes('validMove(destination)') && groupTabs.includes('onMoveTab(id, tabs[index]?.id)') && scripts.check?.includes('scripts/drag-move-check.mjs'),
    'AWB106', publicationFile, '文件移动冲突须确认并按版本发布，标签拖放须按插入位置排序，保留原生拖放回归')
  require(workspaceText.includes('retain && opened') && /html\?\|json\|ya\?ml/.test(workspaceText) &&
    called(refresh, 'gitRefresh').some((call) => call.arguments[2]?.getText() === 'force ? undefined : previous.fileStamp') &&
    files.get(contentFile)?.includes('bytes.length > MAX_DOCUMENT_BYTES') && files.get('src/main/preview.ts')?.includes('Buffer.byteLength(draft) > MAX_DOCUMENT_BYTES') &&
    scripts.check?.includes('scripts/file-tab-refresh-check.mjs'),
    'AWB107', workspaceFile, '保留 HTML 预览实例，按磁盘版本刷新，文本保存与 HTML 草稿沿用同一上限并保留回归')
  require(called(named(pty, 'flushInput'), 'setTimeout').length && called(named(pty, 'flushInput'), 'charCodeAt').length &&
    files.get('src/main/pty.ts')?.includes('useConptyDll: true') && scripts.check?.includes('scripts/terminal-paste-size-check.mjs'),
    'AWB108', 'src/main/pty.ts', '大文本粘贴分批转发，避免拆分 Unicode 字符并保留真实 PTY 回归')
  require(files.get('src/renderer/StructuredSource.tsx')?.includes('preparePlaceholder:') &&
    sidebarCss.includes('.cm-foldGutter .cm-gutterElement { position: relative; min-width: 24px; }') &&
    sidebarCss.includes('.cm-gutters:not(:hover) .structured-fold-toggle[data-expanded="true"]') &&
    /\.structured-fold-preview\s*\{[^}]*vertical-align:\s*baseline\b/.test(sidebarCss) &&
    files.get('src/renderer/FilePane.tsx')?.includes('transformJson(document.draft') &&
    files.get('src/renderer/structured-source.ts')?.includes('JSON.parse(text)') && scripts.check?.includes('scripts/structured-source-check.mjs'),
    'AWB110', 'src/renderer/StructuredSource.tsx', '结构化源码保留独立折叠列和内容摘要，JSON 源码变换验证语法并走草稿')
  return errors
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const errors = checkInvariants(projectFiles())
  const architectureErrors = checkArchitecture(architectureFiles())
  for (const error of errors) console.error(`${error.file}: ${error.id} ${error.message}`)
  for (const error of architectureErrors) console.error(formatArchitectureError(error))
  if (errors.length || architectureErrors.length) process.exitCode = 1
  else console.log('Project invariant lint passed')
}
