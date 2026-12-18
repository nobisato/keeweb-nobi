#!/usr/bin/env python3
"""Writes THIRD-PARTY-LICENSES.txt: the licences of everything that ships inside the app.
Needs what docs/android.md lists, for the Android libraries."""
import json, pathlib, re, subprocess, xml.etree.ElementTree as xml, zipfile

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
for name in ['@fontsource-variable/inter', '@fontsource-variable/jetbrains-mono', '@tauri-apps/api', 'kdbxweb', 'fflate', 'jsqr', 'preact', '@scure/bip39', '@noble/hashes', 'uqr']:
    folder = root / 'node_modules' / name
    p = json.loads((folder / 'package.json').read_text())
    add(f"{name} {p['version']}", folder, p['license'])

# The Java libraries in the Android app, with the versions that Gradle settled on.
tree = subprocess.check_output(['./gradlew', '-q', ':app:dependencies', '--configuration', 'universalReleaseRuntimeClasspath'],
                               cwd=root / 'src-tauri/gen/android', text=True)
java = {m[1]: m[3] or m[2] for m in re.finditer(r'--- ([\w.-]+:[\w.-]+):([\w.-]+)(?: -> ([\w.-]+))?', tree)}
assert java, 'Gradle listed no libraries'
cache = pathlib.Path.home() / '.gradle/caches/modules-2/files-2.1'
apache = next(text for text in found if text.startswith('Apache License') and 'END OF TERMS AND CONDITIONS' in text)
for name, version in sorted(java.items()):
    folder = cache.joinpath(*name.split(':'), version)
    pom = xml.parse(next(folder.glob('*/*.pom'))).getroot()
    names = [e.text.strip() for e in pom.iterfind('.//{*}license/{*}name')]
    # Jackson and a few others name their licence only in a parent.
    assert all('apache' in n.lower() for n in names), (name, names)
    notices = []
    for p in [*folder.glob('*/*.jar'), *folder.glob('*/*.aar')]:
        with zipfile.ZipFile(p) as z:
            notices += [z.read(n).decode('utf-8', 'replace').strip() for n in z.namelist() if re.fullmatch(r'META-INF/NOTICE(\.\w+)?', n)]
    if not names:
        print('check by hand:', name, version)
    found.setdefault('\n\n'.join([*notices, apache]), []).append(f'{name} {version} (Apache-2.0)')

# Not software, but shipped: the words for passphrases (src/assets/words.txt, without the four with a dash).
found.setdefault(
    'Copyright Electronic Frontier Foundation. Licensed under the Creative Commons Attribution 3.0 United States\n'
    'licence, https://creativecommons.org/licenses/by/3.0/us/. Source: https://www.eff.org/dice',
    [],
).append('EFF Large Wordlist for Passphrases (CC-BY-3.0-US)')

line = '=' * 80
out = ['KeeWeb Nobi contains the following software, under these licences.']
out += [f"{line}\n{chr(10).join(names)}\n{line}\n\n{text}" for text, names in found.items()]
(root / 'THIRD-PARTY-LICENSES.txt').write_text('\n\n'.join(out) + '\n')
print(len(seen) + 10 + len(java), 'packages,', sum(t.startswith('No licence file') for t in found), 'kinds without a licence file')
