import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {existsSync} from 'node:fs';

const exe=fileURLToPath(new URL('../WebLearningHost/WebLearningHost.exe',import.meta.url));
if(process.platform!=='win32'||!existsSync(exe)){
  console.error('请使用打包后的 Windows 版，或手动配置该平台的本地 MCP 可执行文件。');
  process.exit(1);
}
const child=spawn(exe,['--mcp'],{stdio:['inherit','inherit','inherit'],windowsHide:true});
child.on('error',(error)=>{console.error(error.message);process.exitCode=1;});
child.on('close',(code)=>{process.exitCode=code??1;});
