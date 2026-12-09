// Foreground dev-server fixture; --fork simulates npm launching a framework child.
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
if(process.argv.includes('--fork')) {
  const child=spawn(process.execPath,[fileURLToPath(import.meta.url),process.argv[2]],{stdio:'inherit'});
  child.on('exit',code=>process.exit(code??0));
} else {
  const server=createServer((_req,res)=>{res.setHeader('Content-Type','text/plain');res.end('Managed Gibbon fixture');});
  server.listen(Number(process.argv[2]),'127.0.0.1',()=>console.log(JSON.stringify({pid:process.pid,port:server.address().port})));
  const stop=()=>server.close(()=>process.exit(0));process.once('SIGTERM',stop);process.once('SIGINT',stop);
}
