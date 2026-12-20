'use strict'
// DOM helpers, sheets and the control row shared by every screen.
const $ = id => document.getElementById(id)
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x))
const store = {
  get(key, fallback) { try { return JSON.parse(localStorage.getItem('rt.ui.' + key)) ?? fallback } catch { return fallback } },
  set(key, value) { try { localStorage.setItem('rt.ui.' + key, JSON.stringify(value)) } catch {} }
}

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag)
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') node.className = v
    else if (k.startsWith('on')) node[k] = v
    else if (k === 'text') node.textContent = v
    else if (v !== false && v != null) node.setAttribute(k, v)
  }
  node.append(...children.flat(3).filter(c => c != null && c !== false && c !== 0))
  return node
}
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  const use = document.createElementNS(svg.namespaceURI, 'use')
  use.setAttribute('href', '#i-' + name)
  svg.append(use)
  return svg
}
const setIcon = (button, name) => button.querySelector('use').setAttribute('href', '#i-' + name)
const button = (text, onclick, cls = 'btn', extra = {}) => el('button', {class: cls, onclick, ...extra}, text)
const chip = (text, pressed, fn) => button(text, fn, '', pressed == null ? {} : {'aria-pressed': String(pressed)})
const note = text => el('div', {class: 'note', text})
const heading = text => el('h2', {text})
function tabs(root, names, current, pick) {
  root.replaceChildren(...names.map(n => button(n, () => pick(n), '', {role: 'tab', 'aria-selected': String(n === current)})))
}

const clock = s => {
  if (!isFinite(s)) return '–:––'
  s = Math.max(0, Math.floor(s))
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60
  return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s % 60).padStart(2, '0')
}
const signed = (n, digits = 0) => {
  const text = Math.abs(n).toFixed(digits)
  return (+text === 0 ? '' : n > 0 ? '+' : '−') + text
}
const plural = (n, word) => n.toLocaleString() + ' ' + word + (n === 1 ? '' : 's')
const percent = v => Math.round(v) + '%'
const fileName = text => text.replace(/[\\/:*?"<>|]/g, '').trim() || 'Roomtone'

let toastTimer
function toast(text) {
  $('toast').textContent = text
  $('toast').hidden = false
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => $('toast').hidden = true, 3200)
}

// ---------- Sheets ----------
const sheet = $('sheet')
let sheetLocked = false
function openSheet(title, ...content) {
  sheet.replaceChildren(el('h2', {text: title}), ...content.flat(3).filter(Boolean))
  if (!sheet.open) sheet.showModal()
  sheet.scrollTop = 0
}
const closeSheet = () => { if (sheet.open && !sheetLocked) sheet.close() }
sheet.onclick = e => { if (e.target === sheet) closeSheet() }
sheet.oncancel = e => { if (sheetLocked) e.preventDefault() }

function choice(text, fn, {note: small, pressed} = {}) {
  return el('button', {class: 'choice', 'aria-pressed': pressed == null ? null : String(pressed), onclick: () => { closeSheet(); fn() }},
    el('span', {}, text, small && el('small', {text: small})))
}
// Resolves once the dialog has fully closed, so the caller may open another one.
const whenClosed = value => new Promise(resolve => sheet.addEventListener('close', () => resolve(value()), {once: true}))

function ask(title, value, {long, ok = 'Save', note: text} = {}) {
  const input = long ? el('textarea', {'aria-label': title}) : el('input', {type: 'text', enterkeyhint: 'done', 'aria-label': title})
  input.value = value
  let answer = null
  const done = () => { answer = input.value.trim(); closeSheet() }
  if (!long) input.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); done() } }
  return afterSheet(() => {
    openSheet(title, text && el('p', {text}), input, el('div', {class: 'actions'}, button('Cancel', closeSheet), button(ok, done, 'btn main')))
    input.focus()
    if (!long) input.select()
    return whenClosed(() => answer)
  })
}
function confirmSheet(title, text, ok) {
  let yes = false
  return afterSheet(() => {
    openSheet(title, el('p', {text}), el('div', {class: 'actions'}, button('Cancel', closeSheet), button(ok, () => { yes = true; closeSheet() }, 'btn main')))
    return whenClosed(() => yes)
  })
}
// The close event of a dialog arrives a task later. Let it pass before opening the next one.
const afterSheet = open => new Promise(resolve => setTimeout(() => resolve(open()), 0))

function pickFile(accept, fn) {
  const input = $('file')
  input.accept = accept
  input.value = ''
  input.onchange = () => input.files[0] && fn(input.files[0])
  input.click()
}

// ---------- Control row: name, live value and reset on top; minus, slider and plus below ----------
// curve 'log' spreads a frequency range evenly by ear. centre draws the fill from that value.
function control(label, get, change, {min, max, step = 1, fmt, reset = 0, curve = 'linear', centre = null}) {
  const log = curve === 'log'
  const toSlider = v => log ? Math.log(v / min) / Math.log(max / min) * 1000 : (v - min) / (max - min) * 1000
  const snap = v => clamp(log ? Math.round(v) : +(Math.round(v / step) * step).toFixed(4), min, max)
  const fromSlider = x => snap(log ? min * (max / min) ** (x / 1000) : min + x / 1000 * (max - min))
  const nudge = d => change(snap(log ? get() * 1.06 ** d : get() + d * step))

  const value = el('button', {class: 'value', 'aria-label': 'Type a value for ' + label, onclick: async () => {
    const typed = await ask(label, String(+get().toFixed(2)), {ok: 'Set'})
    const n = parseFloat((typed ?? '').replace(',', '.').replace('−', '-'))
    if (isFinite(n)) change(clamp(n, min, max))
  }})
  const back = el('button', {class: 'icon reset', 'aria-label': 'Reset ' + label, onclick: () => change(reset)}, icon('reset'))
  const range = el('input', {type: 'range', min: 0, max: 1000, step: 'any', 'aria-label': label})
  range.oninput = () => change(fromSlider(+range.value))
  range.onkeydown = e => {
    const d = {ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1}[e.key]
    if (d) { e.preventDefault(); nudge(d) }
  }
  const press = d => {
    const b = el('button', {class: 'icon', 'aria-label': (d < 0 ? 'Decrease ' : 'Increase ') + label}, icon(d < 0 ? 'minus' : 'plus'))
    let timer, repeated = false
    const again = wait => { repeated = true; nudge(d); timer = setTimeout(again, Math.max(50, wait * .72), Math.max(50, wait * .72)) }
    b.onpointerdown = () => { repeated = false; timer = setTimeout(again, 400, 260) }
    b.onpointerup = b.onpointercancel = b.onpointerleave = () => clearTimeout(timer)
    b.onclick = () => { if (!repeated) nudge(d); repeated = false }
    return b
  }
  const root = el('div', {class: 'row'},
    el('div', {class: 'head'}, el('span', {text: label}), value, back),
    el('div', {class: 'slide'}, press(-1), range, press(1)))
  root.refresh = () => {
    const v = get(), at = toSlider(v) / 10, mid = centre === null ? 0 : toSlider(centre) / 10
    value.textContent = fmt(v)
    range.value = at * 10
    range.setAttribute('aria-valuetext', fmt(v))
    range.style.setProperty('--from', Math.min(at, mid) + '%')
    range.style.setProperty('--to', Math.max(at, mid) + '%')
    back.disabled = Math.abs(v - reset) < 1e-6
  }
  root.refresh()
  return root
}
