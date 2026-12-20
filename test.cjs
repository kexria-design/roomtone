const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {spawn} = require('node:child_process')
const {once} = require('node:events')
const http = require('node:http')
const wait = require('node:timers/promises').setTimeout

// Runs inside Roomtone after the local file input has fired.
async function playback() {
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
  async function until(check, label) {
    for (let i = 0; i < 160; i++) {
      if (a.error) throw Error(a.error.message)
      if (check()) return
      await sleep(50)
    }
    throw Error('Timed out waiting for ' + label)
  }
  await until(() => visible.length === 2, 'two songs')
  startAll(false)
  tab(1)
  const tracks = []
  for (let j = 0; j < 2; j++) {
    if (j) step(1)
    await until(() => a.currentSrc === queue[j].url && !a.paused &&
      a.currentTime > .25 && ctx.state === 'running', 'playback of ' + queue[j].name)
    if (!j) {
      v[17] = 150
      apply(2)
    }
    await sleep(250)
    const start = a.currentTime, t = performance.now()
    const samples = new Uint8Array(meter.frequencyBinCount)
    let peak = 0
    do {
      await sleep(50)
      meter.getByteFrequencyData(samples)
      peak = Math.max(peak, ...samples)
    } while (performance.now() - t < 1500 || (!peak && performance.now() - t < 6000))
    const end = a.currentTime, seconds = (performance.now() - t) / 1000
    tracks.push({name:current.name, duration:a.duration, start, end, seconds,
      speed:(end-start)/seconds, peak, rate:a.playbackRate})
    if (!j) {
      for (let i = 0; i < presets.length; i++) apply(i)
      $('seek').value=500
      $('seek').dispatchEvent(new Event('input'))
      await until(()=>!a.seeking && Math.abs(a.currentTime-a.duration/2)<2,'seek')
      if(a.paused) throw Error('Paused after seek')
      lists.push(['Test mix',queue.map(s=>s.id)])
      collections(lists.length-1)
      render()
      if (visible.length!==2 || read('lists',[]).at(-1)[1].length!==2) throw Error('Playlist failed')
    }
  }
  repeatMode(1)
  return {tracks, loop:a.loop, spaces:presets.length}
}

async function run() {
  let files = process.argv.slice(2).map(f => path.resolve(f))
  if (new Set(files).size !== 2 || files.length !== 2 || !files.every(f => fs.statSync(f).isFile()))
    throw Error('Expected two distinct local audio files')
  // Simulate the shell's library endpoint and byte-range streams on loopback.
  const adapter = process.env.TEST_ADAPTER==='1'
  const server = http.createServer((req,res)=>{
    if (adapter && req.url==='/library') {
      res.setHeader('Content-Type','application/json')
      return res.end(JSON.stringify(files.map((f,i)=>[String(i),path.basename(f),'Local','0','0'])))
    }
    if (adapter && /^\/music\/[01]$/.test(req.url)) {
      const file=files[+req.url.at(-1)], size=fs.statSync(file).size
      const start=parseInt(req.headers.range?.slice(6))||0
      res.setHeader('Content-Type','audio/mpeg')
      res.setHeader('Accept-Ranges','bytes')
      res.setHeader('Content-Length',size-start)
      res.setHeader('Cache-Control','no-store')
      if(req.headers.range){
        res.statusCode=206
        res.setHeader('Content-Range','bytes '+start+'-'+(size-1)+'/'+size)
      }
      return fs.createReadStream(file,{start}).pipe(res)
    }
    res.setHeader('Content-Type','text/html')
    let page=fs.readFileSync(path.join(__dirname,'index.html'),'utf8')
    if(adapter) page=page.replaceAll('https://roomtone.invalid/','http://127.0.0.1:'+server.address().port+'/')
    res.end(page)
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'roomtone-'))
  const chrome = spawn('C:/Program Files/Google/Chrome/Application/chrome.exe', [
    '--headless=new','--disable-gpu','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1','--disable-background-networking','--mute-audio','--no-first-run',
    '--autoplay-policy=no-user-gesture-required','--remote-debugging-port=0',
    '--user-data-dir=' + profile, 'http://127.0.0.1:'+server.address().port+'/index.html'
  ], {stdio:'ignore', windowsHide:true})
  const closed = once(chrome, 'close')
  let ws
  try {
    const portFile = path.join(profile,'DevToolsActivePort')
    for (let i=0; i<100 && !fs.existsSync(portFile) && chrome.exitCode === null; i++) await wait(100)
    const port = fs.readFileSync(portFile,'utf8').split(/\s/)[0]
    const pages = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json()
    ws = new WebSocket(pages.find(p => p.type === 'page').webSocketDebuggerUrl)
    await once(ws,'open',{signal:AbortSignal.timeout(5000)})
    let id = 0, handle
    ws.onmessage = event => handle(event)
    function send(method, params={}) {
      return new Promise((resolve,reject) => {
        const timer = setTimeout(() => reject(Error('Timeout: ' + method)), 15000)
        handle = event => {
          const msg = JSON.parse(event.data)
          if (msg.id !== id) return
          clearTimeout(timer)
          if (msg.error) reject(Error(method + ': ' + msg.error.message))
          else resolve(msg.result)
        }
        ws.send(JSON.stringify({id:++id, method, params}))
      })
    }
    await send('Runtime.enable')
    let nodeId
    for (let i=0; i<50 && !nodeId; i++) {
      await wait(600)
      const {root} = await send('DOM.getDocument',{depth:0})
      nodeId = (await send('DOM.querySelector',{nodeId:root.nodeId,selector:'#files'})).nodeId
    }
    if (!nodeId) throw Error('Missing file input')
    if(!adapter) await send('DOM.setFileInputFiles',{nodeId,files})
    const {result,exceptionDetails} = await send('Runtime.evaluate',{
      expression:'(' + playback.toString() + ')()', userGesture:true, awaitPromise:true, returnByValue:true
    })
    if (exceptionDetails) throw Error(result.description || exceptionDetails.text)
    const data = result.value
    console.log(JSON.stringify(data,null,2))
    if (!data.loop || !data.spaces || new Set(data.tracks.map(t=>t.name)).size !== 2 ||
      !data.tracks.every(t => t.duration > 0 && t.peak > 0 && t.rate === 1.5 && Math.abs(t.speed-1.5)<.15))
      throw Error('Playback checks failed')
  } finally {
    server.close()
    if (ws?.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({id:99999, method:'Browser.close'}))
      ws.close()
    }
    const timer = setTimeout(()=>chrome.kill(),2000)
    await closed
    clearTimeout(timer)
    fs.rmSync(profile,{recursive:true,force:true,maxRetries:5})
  }
}
run().catch(error => {console.error(error); process.exitCode = 1})

