#!/usr/bin/env python3
"""Writes THIRD-PARTY-LICENSES.txt: the licences of everything that ships inside the app."""
import json, pathlib, re, subprocess

root = pathlib.Path(__file__).resolve().parent.parent
found = {}  # licence text -> packages


def add(name, folder, spdx):
    files = sorted(p for p in folder.iterdir() if p.is_file() and re.match(r'(licen[sc]e|copying|notice|copyright|unlicense|ofl)', p.name, re.I))
    text = '\n\n'.join(p.read_text('utf-8', 'replace').strip() for p in files)
    found.setdefault(text or f'No licence file in the package. Declared licence: {spdx}', []).append(f'{name} ({spdx})')


meta = json.loads(subprocess.check_output(
    ['cargo', 'metadata', '--locked', '--format-version', '1',
     '--filter-platform', 'x86_64-unknown-linux-gnu', '--filter-platform', 'aarch64-linux-android'], cwd=root / 'src-tauri'))
packages = {p['id']: p for p in meta['packages']}
nodes = {n['id']: n for n in meta['resolve']['nodes']}
todo, seen = [meta['resolve']['root']], set()
while todo:
    i = todo.pop()
    if i in seen:
        continue
    seen.add(i)
    todo += [d['pkg'] for d in nodes[i]['deps'] if any(k['kind'] is None for k in d['dep_kinds'])]
for i in sorted(seen - {meta['resolve']['root']}, key=lambda i: packages[i]['name']):
    p = packages[i]
    add(f"{p['name']} {p['version']}", pathlib.Path(p['manifest_path']).parent, p['license'] or 'see text')

# xmldom is replaced by the web view's own parser and does not ship.
for name in ['@fontsource-variable/inter', '@fontsource-variable/jetbrains-mono', '@tauri-apps/api', 'kdbxweb', 'fflate', 'preact']:
    folder = root / 'node_modules' / name
    p = json.loads((folder / 'package.json').read_text())
    add(f"{name} {p['version']}", folder, p['license'])

line = '=' * 80
out = ['KeeWeb Nobi contains the following software, under these licences.']
out += [f"{line}\n{chr(10).join(names)}\n{line}\n\n{text}" for text, names in found.items()]
(root / 'THIRD-PARTY-LICENSES.txt').write_text('\n\n'.join(out) + '\n')
print(len(seen) + 5, 'packages,', sum(t.startswith('No licence file') for t in found), 'kinds without a licence file')
