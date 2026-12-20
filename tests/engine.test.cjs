// Checks the audio engine in headless Chrome. No dependencies.
//   node tests/engine.test.cjs [--http] [part of a test name ...]
// The page is opened from file:// unless --http is given.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), http = require('node:http')
const {spawn} = require('node:child_process'), {once} = require('node:events')
const wait = require('node:timers/promises').setTimeout

const args = process.argv.slice(2), overHttp = args.includes('--http'), wanted = args.filter(a => !a.startsWith('--'))
const root = path.join(__dirname, '..')

async function run() {
  let server, url = require('node:url').pathToFileURL(path.join(__dirname, 'engine.html')).href
  if (overHttp) {
    server = http.createServer((req, res) => {
      const file = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname))
      if (!file.startsWith(root) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.statusCode = 404; return res.end() }
      res.setHeader('Content-Type', {'.html': 'text/html', '.js': 'text/javascript'}[path.extname(file)] || 'application/octet-stream')
      fs.createReadStream(file).pipe(res)
    }).listen(0, '127.0.0.1')
    await once(server, 'listening')
    url = `http://127.0.0.1:${server.address().port}/tests/engine.html`
  }
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'roomtone-engine-'))
  const chrome = spawn(process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe', [
    '--headless=new', '--disable-gpu', '--mute-audio', '--no-first-run', '--disable-background-networking', '--disable-extensions',
    '--autoplay-policy=no-user-gesture-required', '--disable-renderer-backgrounding', '--remote-debugging-port=0', '--user-data-dir=' + profile, url
  ], {stdio: 'ignore', windowsHide: true})
  const closed = once(chrome, 'close')
  let ws, failed = 0
  try {
    const portFile = path.join(profile, 'DevToolsActivePort')
    for (let i = 0; i < 300 && !(fs.existsSync(portFile) && fs.readFileSync(portFile, 'utf8').includes('\n')); i++) {
      if (chrome.exitCode !== null) throw Error('Chrome did not start')
      await wait(100)
    }
    const port = fs.readFileSync(portFile, 'utf8').split(/\s/)[0]
    const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
    ws = new WebSocket(pages.find(p => p.type === 'page').webSocketDebuggerUrl)
    await once(ws, 'open')
    const pending = new Map()
    let id = 0
    ws.onmessage = ({data}) => {
      const m = JSON.parse(data)
      if (m.method === 'Runtime.exceptionThrown') { failed++; console.log('     uncaught:', m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text) }
      if (m.method === 'Runtime.consoleAPICalled' && m.params.type !== 'log') console.log('     console:', m.params.args.map(a => a.description || a.value).join(' '))
      pending.get(m.id)?.(m)
      pending.delete(m.id)
    }
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const n = ++id, timer = setTimeout(() => { pending.delete(n); reject(Error('No answer within 4 minutes')) }, 240000)
      pending.set(n, m => { clearTimeout(timer); m.error ? reject(Error(m.error.message)) : resolve(m.result) })
      ws.send(JSON.stringify({id: n, method, params}))
    })
    const evaluate = async expression => {
      const {result, exceptionDetails} = await send('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true, userGesture: true})
      if (exceptionDetails) throw Error(exceptionDetails.exception?.description || exceptionDetails.text)
      return result.value
    }
    await send('Runtime.enable')
    for (let i = 0; i < 100 && !await evaluate('typeof cases === "object"').catch(() => false); i++) await wait(100)
    const names = (await evaluate('Object.keys(cases)')).filter((n, i) => !wanted.length || !i || wanted.some(w => n.includes(w)))
    for (const name of names) {
      const start = Date.now()
      try {
        const info = await evaluate(`cases[${JSON.stringify(name)}]()`)
        console.log(`ok   ${name} (${((Date.now() - start) / 1000).toFixed(1)} s)${info ? '  ' + JSON.stringify(info) : ''}`)
      } catch (error) {
        failed++
        console.log(`FAIL ${name}: ${error.message}`)
      }
    }
    console.log(failed ? `${failed} failed` : `All ${names.length} passed`)
  } finally {
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({id: 1e9, method: 'Browser.close'}))
    const timer = setTimeout(() => chrome.kill(), 4000)
    await closed
    clearTimeout(timer)
    ws?.close()
    server?.close()
    try { fs.rmSync(profile, {recursive: true, force: true, maxRetries: 10, retryDelay: 200}) } catch {}
  }
  if (failed) process.exitCode = 1
}
run().catch(error => { console.error(error); process.exitCode = 1 })
