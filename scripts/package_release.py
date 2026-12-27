"""Build the isolated Chrome upload and Windows installer payload."""
import argparse
from base64 import b64decode
from hashlib import sha256
import json
from pathlib import Path
import re
import sys
from urllib.parse import urlsplit
from zipfile import ZIP_DEFLATED, ZipFile


PROJECT=Path(__file__).resolve().parents[1]
EXTENSION=('appearance.js','date-range.js','filter-options.js','help.css','help.html','help.js','learn.js',
           'panel.css','panel.html','panel.js','presence.js','report.css','report.html',
           'report.js','status-labels.js','worker.js','USER_GUIDE.md')


def add_notices(package):
    python=Path(sys.base_prefix)
    for license in sorted(python.glob('LICENSE*.txt')):
        package.write(license,'third-party/Python/'+license.name)
    for tcl in (python/'tcl',python/'Library'/'lib'):
        for license in sorted(tcl.glob('*/license.terms')):
            package.write(license,'third-party/Tcl-Tk/'+license.parent.name+'-'+license.name)
    vendor=PROJECT/'build'/'vendor'
    for metadata in sorted(vendor.glob('*.dist-info')):
        for license in sorted(metadata.rglob('*')):
            if license.is_file() and license.name.lower().startswith(('license','copying','notice')):
                package.write(license,'third-party/'+license.relative_to(vendor).as_posix())


def build_windows_bundle():
    extension=PROJECT/'extension'
    manifest=json.loads((extension/'manifest.json').read_text(encoding='utf-8'))
    dist=PROJECT/'dist'
    installer=dist/'WebLearningSetup.exe'
    if not installer.is_file():
        raise ValueError('请先构建 Windows 图形安装器。')
    with ZipFile(dist/'WebLearning-Windows-x64.zip','w',ZIP_DEFLATED) as package:
        package.write(installer,installer.name)
        package.write(PROJECT/'START-HERE.txt','START-HERE.txt')
        for name in (*EXTENSION,*manifest.get('icons',{}).values(),'manifest.json','release.js'):
            package.write(extension/name,'extension/'+name)
        add_notices(package)


def build(store_id, installer_url):
    if store_id and not re.fullmatch(r'[a-p]{32}',store_id):
        raise ValueError('Chrome 应用商店扩展 ID 应为 32 个小写字母（a–p）。')
    if installer_url:
        page=urlsplit(installer_url)
        if (page.scheme,page.netloc)!=('https','github.com') or not re.fullmatch(r'/[^/]+/[^/]+/releases(?:/[^\s?#]+)?/?',page.path) or page.query or page.fragment:
            raise ValueError('请提供公开的 GitHub Releases HTTPS 链接。')
    if store_id and not installer_url:
        raise ValueError('正式商店构建需要配置 GitHub Releases 地址。')
    extension=PROJECT/'extension'
    manifest=json.loads((extension/'manifest.json').read_text(encoding='utf-8'))
    dev_key=manifest.pop('key')
    dev_id=sha256(b64decode(dev_key)).hexdigest()[:32].translate(str.maketrans('0123456789abcdef','abcdefghijklmnop'))
    version=manifest['version']
    if f"VERSION = '{version}'" not in (PROJECT/'host.py').read_text(encoding='utf-8') or json.loads((PROJECT/'plugin.json').read_text(encoding='utf-8'))['version']!=version:
        raise ValueError('扩展、归档组件和 Agent 插件的版本不一致。')
    with ZipFile(PROJECT/'dist'/'chrome-web-store.zip','w',ZIP_DEFLATED) as package:
        package.writestr('manifest.json',json.dumps(manifest,ensure_ascii=False,indent=2))
        package.writestr('release.js',f'export const installerUrl={json.dumps(installer_url)};\n')
        for name in (*EXTENSION,*manifest.get('icons',{}).values()):
            package.write(extension/name,name)
    out=PROJECT/'dist'
    with ZipFile(PROJECT/'build'/'windows-companion.zip','w',ZIP_DEFLATED) as package:
        ids=list(dict.fromkeys(value for value in (dev_id,store_id) if value))
        package.writestr('release-info.json',json.dumps({'extension_ids':ids,'version':version}))
        for path in sorted((out/'WebLearningHost').rglob('*')):
            if path.is_file():
                package.write(path,path.relative_to(out).as_posix())


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--store-id',default='')
    parser.add_argument('--installer-url',default='')
    parser.add_argument('--windows-bundle',action='store_true')
    args=parser.parse_args()
    if args.windows_bundle:
        build_windows_bundle()
    else:
        build(args.store_id,args.installer_url)
