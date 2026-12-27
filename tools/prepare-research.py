"""Prepare ONE read-only research toolchain for this installation, on demand.
Run this file with Windows Python 3.14 x64 in isolated mode (-I). No accounts,
general-purpose user site-packages, Git configuration or global installs.
"""
import argparse
from pathlib import Path
import os, shutil, subprocess, sys, json

base=Path(__file__).resolve().parents[1]
kit=base/'runtime'/'research'
lock=base/'tools'/'research-wheels.txt'
parser=argparse.ArgumentParser()
parser.add_argument('--wheels',type=Path,help='Local directory of previously downloaded wheels')
opts=parser.parse_args()
if sys.platform!='win32' or sys.version_info[:2]!=(3,14) or sys.maxsize<2**32:
    raise SystemExit('Use Windows x64 Python 3.14.')
if kit.exists() or kit.is_symlink() or kit.parent.is_junction():
    raise SystemExit('Existing or linked destination. Do not overwrite an in-use kit.')
kit.mkdir(parents=True)
wheels=kit/'wheels'
wheels.mkdir()
pip=[sys.executable,'-I','-m','pip','--isolated','--disable-pip-version-check']
spec=['--no-input','--only-binary=:all:','--no-deps','--require-hashes','-r',str(lock)]
source=['--no-index','--find-links',str(opts.wheels.resolve())] if opts.wheels else ['--index-url','https://pypi.org/simple']
subprocess.run([*pip,'download',*source,*spec,'--dest',str(wheels)],check=True)
py=Path(sys.base_prefix)
dst=kit/'python'
dst.mkdir()
for f in py.iterdir():
    if f.is_file() and (f.name in ('python.exe','python3.dll','python314.dll','LICENSE.txt') or f.name.startswith('vcruntime') and f.suffix=='.dll'):
        shutil.copy2(f,dst/f.name)
def tree(src,dest):
    shutil.copytree(src,dest,ignore=shutil.ignore_patterns('site-packages','__pycache__','test','tests','idlelib','turtledemo'))
tree(py/'DLLs',dst/'DLLs')
tree(py/'Lib',dst/'Lib')
site=dst/'Lib/site-packages'
subprocess.run([*pip,'install',*spec,'--no-index','--no-compile','--find-links',str(wheels),'--target',str(site)],check=True)
for f in (py/'Lib/site-packages').glob('pip*'):
    if f.name=='pip' or f.name.startswith('pip-') and f.name.endswith('.dist-info'):
        tree(f,site/f.name)
node=Path(shutil.which('node.exe')).resolve()
shutil.copy2(node,kit/'node.exe')
npm=node.parent/'node_modules/npm'
if npm.is_dir() and (node.parent/'npm.cmd').is_file():
    tree(npm,kit/'node_modules/npm')
    shutil.copy2(node.parent/'npm.cmd',kit/'npm.cmd')
uv=shutil.which('uv.exe')
if uv: shutil.copy2(uv,kit/'uv.exe')
codex=json.loads(subprocess.check_output([node,'--input-type=module','-e',
    "import {binaries} from './server/harness/process.mjs';console.log(JSON.stringify(binaries.codex||''))"],cwd=base))
if codex: shutil.copy2(codex,kit/'codex.exe')
compiler=Path(os.environ['SystemRoot'])/'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
subprocess.run([compiler,'/nologo','/target:exe','/platform:x64','/optimize+','/codepage:65001',
    '/out:'+str(base/'tools'/'ResearchBox.exe'),base/'tools'/'ResearchBox.cs'],cwd=base,check=True)
(kit/'ready.json').write_text(json.dumps({'version':1,'python':sys.version.split()[0],
    'node':subprocess.check_output([node,'--version'],text=True).strip(),
    'codex':subprocess.check_output([codex,'--version'],text=True).strip() if codex else None,
    'wheels':[w.name.split('-')[0]+' '+w.name.split('-')[1] for w in sorted(wheels.glob('*.whl'))]}),encoding='utf8')
print('Shared research kit ready at',kit)
