import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {existsSync} from 'node:fs';

let cmd;
let args = ['--mcp'];

if(process.platform==='win32'){
  const exe=fileURLToPath(new URL('../WebLearningHost/WebLearningHost.exe',import.meta.url));
  if(!existsSync(exe)){
    console.error('请使用打包后的 Windows 版，或手动配置该平台的本地 MCP 可执行文件。');
    process.exit(1);
  }
  cmd=exe;
}else if(process.platform==='darwin'){
  const launcher=fileURLToPath(new URL('./run-host-macos.sh',import.meta.url));
  const hostPy=fileURLToPath(new URL('../host.py',import.meta.url));
  if(existsSync(launcher)){
    cmd=launcher;
  }else if(existsSync(hostPy)){
    cmd='python3';
    args=[hostPy,'--mcp'];
  }else{
    console.error('未找到 host.py 或 macOS 本地启动脚本，请先运行 ./install-macos.sh。');
    process.exit(1);
  }
}else{
  console.error('请手动配置当前平台的本地 MCP 可执行文件。');
  process.exit(1);
}

const child=spawn(cmd,args,{stdio:['inherit','inherit','inherit'],windowsHide:true});
child.on('error',(error)=>{console.error(error.message);process.exitCode=1;});
child.on('close',(code)=>{process.exitCode=code??1;});
