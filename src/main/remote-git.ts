import { t } from '../shared/i18n'

/** Never let a privileged SSH login publish a new index as itself. */
function gitIdentity(): string {
  return `folder=os.path.realpath(cwd)
metadata=None
while True:
 candidate=os.path.join(folder,'.git')
 if os.path.isdir(candidate):
  metadata=os.path.realpath(candidate); break
 if os.path.isfile(candidate):
  with open(candidate) as source: pointer=source.readline().strip()
  if pointer.startswith('gitdir: '): metadata=os.path.realpath(os.path.join(folder,pointer[8:]))
  break
 parent=os.path.dirname(folder)
 if parent==folder: break
 folder=parent
args=['git','--no-optional-locks','-C',cwd,'-c','core.quotepath=false','-c','core.fsmonitor=false','-c','diff.autoRefreshIndex=false']
sudo=[]
if metadata:
 owner=os.stat(metadata).st_uid
 if owner!=os.geteuid():
  account=pwd.getpwuid(owner)
  if os.geteuid()==0:
   os.initgroups(account.pw_name,account.pw_gid)
   os.setgid(account.pw_gid); os.setuid(owner)
   os.environ['HOME']=account.pw_dir
   for key in ['SUDO_UID','SUDO_GID','SUDO_USER']: os.environ.pop(key,None)
  else:
   sudo=['sudo','-n','-H','-u',account.pw_name,'--']
`
}

export function remoteGitProgram(): string {
  return `import os,sys,pwd
cwd=sys.argv[1]
${gitIdentity()}args=sudo+args+sys.argv[2:]
if sudo:
 import subprocess
 result=subprocess.run(args)
 if result.returncode: sys.stderr.write(${JSON.stringify(t('无法以仓库所有者身份执行 Git，请使用该用户连接或配置免密 sudo。'))}+'\\n')
 sys.exit(result.returncode)
os.execvp(args[0],args)
`
}

// Use a fresh process per repository. A root login drops privileges once,
// before reading status, diffs or untracked files for that repository.
export function repositoryBatchProgram(): string {
  const worker = gitIdentity() + String.raw`
import json,subprocess,stat
def git(*params):
 return subprocess.check_output(sudo+args+list(params), timeout=18).decode('utf-8','replace')
def lines(name):
 try:
  filename=os.path.join(cwd,name)
  if not stat.S_ISREG(os.lstat(filename).st_mode): return 0
  if os.path.commonpath([cwd,os.path.realpath(filename)])!=cwd: return 0
  total=0
  with open(filename,'rb') as source:
   for block in iter(lambda: source.read(262144),b''):
    if b'\0' in block: return 0
    total+=block.count(b'\n')
  return total
 except OSError: return 0
status=git('status','--porcelain=v1','-z','-uall','-b','--','.')
counts={}
tracked=False
entries=iter(status.split('\0'))
for entry in entries:
 if not entry or entry.startswith('## '): continue
 if entry.startswith('?? '): counts[entry[3:]]=lines(entry[3:])
 else:
  tracked=True
  if 'R' in entry[:2] or 'C' in entry[:2]: next(entries,None)
diff=''
if tracked:
 try: diff=git('diff','--relative','--numstat','-z','HEAD','--','.')
 except subprocess.CalledProcessError: diff=git('diff','--relative','--numstat','-z','--','.')
return [status,diff,counts]
`
  return `import json,os,sys,pwd,subprocess,multiprocessing
base,ignored,cached=json.load(sys.stdin)
base=os.path.realpath(base)
# Projects opened inside a repository use the scoped single-repository path.
parent=base
while True:
 if os.path.lexists(os.path.join(parent,'.git')):
  print('null')
  sys.exit(0)
 if parent==os.path.dirname(parent): break
 parent=os.path.dirname(parent)
roots=[]
errors=[]
if cached is None:
 pending=[base]
 while pending:
  folder=pending.pop()
  try:
   with os.scandir(folder) as entries:
    children=[]
    for entry in entries:
     if entry.name=='.git':
      roots.append(folder)
      break
     if entry.name not in ignored and entry.is_dir(follow_symlinks=False): children.append(entry.path)
    else: pending.extend(children)
  except OSError: errors.append(folder)
else:
 roots,errors=cached
def snapshot(cwd):
${worker.trim().split('\n').map(line => ' '+line).join('\n')}
def scan(root):
 try:
  cwd=os.path.realpath(root)
  if cwd!=root or os.path.commonpath([base,cwd])!=base or not os.path.exists(os.path.join(cwd,'.git')): return None
  return snapshot(cwd)
 except (OSError,ValueError,KeyError,subprocess.SubprocessError): return None
results=[]
if roots:
 with multiprocessing.get_context('fork').Pool(min(4,len(roots)),maxtasksperchild=1) as pool:
  results=pool.map(scan,roots,chunksize=1)
print(json.dumps([base,roots,errors,results],ensure_ascii=False))
`
}
