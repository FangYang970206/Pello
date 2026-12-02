import json, os, sys, shutil
p = json.load(sys.stdin)
os.makedirs(p['root'], exist_ok=True)
base = os.path.realpath(p['root'])
if not os.path.isdir(base): raise ValueError(p['folderError'])
directory = base
if p.get('id'):
 directory = os.path.join(base, p['id'])
 os.mkdir(directory)
 try:
  with open(os.path.join(directory, 'AGENTS.md'), 'x', encoding='utf-8') as f: f.write(p['instructions'].replace('{{DIRECTORY}}', directory))
  with open(os.path.join(directory, 'CLAUDE.md'), 'x', encoding='utf-8') as f: f.write('@AGENTS.md\n')
 except BaseException:
  shutil.rmtree(directory)
  raise
print(json.dumps(directory, ensure_ascii=False))
