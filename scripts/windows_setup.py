"""Per-user graphical setup for the Chrome Native Messaging companion."""
import json
import os
from pathlib import Path
import re
import shutil
import sys
import tempfile
import tkinter as tk
from tkinter import messagebox, ttk
import winreg
from zipfile import ZipFile


HOST = 'edu.tsinghua.web_learning_downloader'
REGISTRY_KEY = rf'Software\Google\Chrome\NativeMessagingHosts\{HOST}'
PAYLOAD = Path(__file__).with_name('windows-companion.zip')


def stage(payload, home):
    with ZipFile(payload) as bundle:
        info = json.loads(bundle.read('release-info.json'))
        if not re.fullmatch(r'\d+\.\d+\.\d+', info['version']):
            raise ValueError('安装包版本无效。')
        if not info['extension_ids'] or not all(re.fullmatch(r'[a-p]{32}', value) for value in info['extension_ids']):
            raise ValueError('安装包缺少有效的 Chrome 扩展 ID。')
        home.mkdir(parents=True, exist_ok=True)
        destination = Path(tempfile.mkdtemp(prefix=info['version']+'-', dir=home))
        try:
            members = [name for name in bundle.namelist() if name.startswith('WebLearningHost/')]
            if any(not (destination/name).resolve().is_relative_to(destination.resolve()) for name in members):
                raise ValueError('安装包的文件路径无效。')
            bundle.extractall(destination,members)
            host = destination/'WebLearningHost'/'WebLearningHost.exe'
            if not host.is_file():
                raise ValueError('安装包中缺少本地归档程序。')
            path = destination/(HOST+'.json')
            path.write_text(json.dumps({
                'name':HOST,'description':'Web Learning local file archive','type':'stdio','path':str(host),
                'allowed_origins':[f'chrome-extension://{value}/' for value in info['extension_ids']],
            }),encoding='utf-8')
        except BaseException:
            shutil.rmtree(destination)
            raise
    return path


def install(home):
    manifest = stage(PAYLOAD,home)
    try:
        with winreg.CreateKey(winreg.HKEY_CURRENT_USER,REGISTRY_KEY) as key:
            winreg.SetValueEx(key,'',0,winreg.REG_SZ,str(manifest))
    except OSError:
        shutil.rmtree(manifest.parent)
        raise
    return manifest


def main():
    if len(sys.argv)==3 and sys.argv[1]=='--stage':
        # Verify the packaged runtime in isolation without registering it in Chrome.
        stage(PAYLOAD,Path(sys.argv[2]).resolve())
        return
    home = Path(os.environ['LOCALAPPDATA'])/'WebLearningDownloader'/'companions'
    window = tk.Tk()
    window.title('网络学堂资料同步 · Windows 安装')
    window.resizable(False,False)
    frame = ttk.Frame(window,padding=28)
    frame.pack(fill='both',expand=True)
    ttk.Label(frame,text='安装本地归档组件',font=('Microsoft YaHei UI',16,'bold')).pack(anchor='w',pady=(0,14))
    ttk.Label(frame,text='让 Chrome 扩展把下载的课程资料存到你选的文件夹。\n安装应用于当前 Windows 帐户，无需管理员权限。',
              justify='left').pack(anchor='w',pady=(0,16))
    status = tk.StringVar(value='初次安装或版本更新都可以使用此安装包。')
    ttk.Label(frame,textvariable=status,wraplength=420,justify='left').pack(anchor='w',pady=(0,16))

    def run_install():
        button.state(['disabled'])
        status.set('正在安装，请稍候…')
        window.update_idletasks()
        try:
            install(home)
        except (OSError,ValueError,KeyError) as error:
            messagebox.showerror('安装未完成',str(error),parent=window)
            status.set('安装失败，可以重新安装。')
            button.state(['!disabled'])
        else:
            status.set('安装完成。返回 Chrome 扩展，点击「重新检测」。')

    actions = ttk.Frame(frame)
    actions.pack(anchor='e')
    button = ttk.Button(actions,text='安装或修复',command=run_install)
    button.pack(side='left',padx=(0,8))
    ttk.Button(actions,text='关闭',command=window.destroy).pack(side='left')
    window.mainloop()


if __name__ == '__main__':
    main()
