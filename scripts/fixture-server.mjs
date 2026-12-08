import { createServer } from 'node:http';
const [name = 'Gibbon preview', environmentId = 'unregistered'] = process.argv.slice(2);
const escape = value => value.replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const server = createServer((request, response) => {
  response.setHeader('Content-Type', 'text/html; charset=utf-8');
  response.end(`<!doctype html><html><head><title>${escape(name)}</title><style>body{background:#f7f6ef;color:#284533;font:18px system-ui;max-width:700px;margin:15vh auto;padding:25px}h1{font:54px Georgia;letter-spacing:-2px}code{font-size:13px;color:#879376}input{display:block;margin:30px 0;padding:14px;width:320px;border:1px solid #b4c09d;border-radius:5px;background:#fdfdf6}</style></head><body><p>GIBBON / WORKTREE PREVIEW</p><h1>${escape(name)}</h1><p>This is a real server in a separate Git worktree.</p><code>${escape(environmentId)}</code><input placeholder="A draft worth keeping across tab switches"><a href="/settings">Open a deep link</a><p>Path: ${escape(request.url ?? '/')}</p></body></html>`);
});
server.listen(0, '127.0.0.1', () => {
  const address = server.address();
  process.stdout.write(JSON.stringify({ url: `http://127.0.0.1:${address.port}/`, pid: process.pid }) + '\n');
});
process.on('SIGTERM', () => server.close());
process.on('SIGINT', () => server.close());
