// Stands in for one backend service in the supervisor tests: answers health checks and stops when
// its standard input closes. Behaviour is chosen through arguments.
import { spawn } from 'node:child_process';
import http from 'node:http';

const [name, port, behaviour = 'normal'] = process.argv.slice(2);
if (behaviour === 'crash') { console.error(`${name}: broken on purpose`); process.exit(3); }
if (behaviour === 'grandchild') {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  console.log(`grandchild ${child.pid}`);
}
const expected = { runtime: 'SHINBOT_SERVICE_TOKEN', computer: 'SHINBOT_EXECUTOR_TOKEN', browser: 'SHINBOT_EXECUTOR_TOKEN' }[name];
const server = http.createServer((request, response) => {
  const denied = expected && request.headers.authorization !== `Bearer ${process.env[expected]}`;
  if (request.url === '/environment') return response.end(JSON.stringify(process.env));
  if (request.url === '/crash') process.exit(9);
  response.statusCode = denied ? 401 : request.url === (name === 'runtime' ? '/v1/health' : '/health') ? 200 : 404;
  response.end('{"ok":true}');
});
server.listen(Number(port), '127.0.0.1', () => console.log(`${name} ready`));
if (behaviour !== 'stubborn' && behaviour !== 'grandchild') process.stdin.resume().on('end', () => { console.log(`${name} stopped`); process.exit(0); });
else process.stdin.resume();
