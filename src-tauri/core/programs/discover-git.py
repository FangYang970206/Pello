import os,json,sys
p=json.load(sys.stdin);queue=[os.path.realpath(p['root'])];roots=[];errors=[]
while queue:
 folder=queue.pop(0)
 try:
  entries=list(os.scandir(folder))
  if any(entry.name=='.git' for entry in entries): roots.append(folder);continue
  queue.extend(entry.path for entry in entries if entry.name not in p['ignore'] and entry.is_dir(follow_symlinks=False))
 except OSError as e: errors.append(os.path.relpath(folder,p['root'])+': '+str(e))
print(json.dumps(dict(roots=sorted(roots),errors=errors)))
