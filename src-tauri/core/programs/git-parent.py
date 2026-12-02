import json, os, sys
p = json.load(sys.stdin)
root = os.path.realpath(p['root'])
full = os.path.join(root, p['relative'])
parent = os.path.dirname(full)
while not os.path.exists(parent) and parent != root:
    parent = os.path.dirname(parent)
parent = os.path.realpath(parent)
if os.path.commonpath([root, parent]) != root:
    raise ValueError(p['error'])
print(json.dumps(dict(root=root, parent=parent)))
