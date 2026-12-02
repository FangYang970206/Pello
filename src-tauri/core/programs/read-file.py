import os, sys, json, stat, base64
p=json.load(sys.stdin)
fd=None
try:
 root=os.path.realpath(p['root'])
 fd=os.open(root,os.O_RDONLY|os.O_DIRECTORY)
 parts=p['relative'].split('/')
 for part in parts[:-1]:
  parent=os.open(part,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW,dir_fd=fd)
  os.close(fd); fd=parent
 f=os.open(parts[-1],os.O_RDONLY|os.O_NONBLOCK|os.O_NOFOLLOW,dir_fd=fd)
 try:
  before=os.fstat(f)
  if not stat.S_ISREG(before.st_mode): raise ValueError(p['unsafe'])
  stamp=lambda s:f'{s.st_dev}:{s.st_ino}:{s.st_size}:{s.st_mtime_ns}:{s.st_ctime_ns}'
  key=stamp(before)
  if before.st_size>p['limit']: print('PELLO-LARGE '+key+'\n')
  elif key==p.get('known'): print('PELLO-STAMP '+key+'\n')
  else:
   chunks=[]; remaining=before.st_size
   while remaining:
    chunk=os.read(f,min(remaining,65536))
    if not chunk: break
    chunks.append(chunk); remaining-=len(chunk)
   if remaining or stamp(os.fstat(f))!=key: raise ValueError(p['changed'])
   print('PELLO-STAMP '+key+'\n'+base64.b64encode(b''.join(chunks)).decode())
 finally: os.close(f)
except FileNotFoundError: print('PELLO-MISSING\n')
finally:
 if fd is not None: os.close(fd)
