// Runs a probe file in headless Chrome on index.html?mute in this folder (a copy of dist/index.html) and prints the return value of the probe as JSON.
// Usage: node bench.js [probe file, default probe.js] [extra query]
const { spawn } = require('child_process');
const fs = require('fs');
const dir = __dirname;
// CHROME_PATH overrides the default install path of Chrome on Windows.
const chrome = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const browser = spawn(chrome, ['--headless=new', '--remote-debugging-port=9333', '--user-data-dir=' + dir + '/profile',
  '--autoplay-policy=no-user-gesture-required', '--no-first-run', '--disable-background-timer-throttling', 'about:blank'], { stdio: 'ignore' });
const wait = ms => new Promise(r => setTimeout(r, ms));
async function run(wsUrl) {
  const ws = new WebSocket(wsUrl); await new Promise(r => ws.onopen = r);
  let id = 0; const pending = new Map();
  ws.onmessage = m => { const d = JSON.parse(m.data); if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); } };
  const send = (method, params) => new Promise(r => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  await send('Page.enable');
  await send('Page.navigate', { url: require('url').pathToFileURL(dir + '/index.html').href + '?mute' + (process.argv[3] || '') });
  await wait(3000);
  const code = fs.readFileSync(dir + '/' + (process.argv[2] || 'probe.js'), 'utf8');
  const res = await send('Runtime.evaluate', { expression: code, awaitPromise: true, returnByValue: true, timeout: 900000 });
  console.log(JSON.stringify(res.result && res.result.result ? res.result.result.value : res));
  ws.close();
}
(async () => {
  for (let i = 0; i < 60; i++) {
    try { const j = await (await fetch('http://127.0.0.1:9333/json')).json(); const pg = j.find(x => x.type === 'page'); if (pg) { await run(pg.webSocketDebuggerUrl); break; } } catch (e) {}
    await wait(250);
  }
  browser.kill(); process.exit(0);
})().catch(e => { console.error(e); browser.kill(); process.exit(1); });
