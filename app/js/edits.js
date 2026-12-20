// Non-destructive edit lists. Pure functions: every operation returns a new edit and leaves its input alone.
// Times called t are on the edited timeline, times called src are in the original file.
const Edits = (() => {
  const MIN = 0.01
  const length = c => c.end - c.start
  const clip = (start, end, extra) => ({start, end, gain: 1, fadeIn: 0, fadeOut: 0, reverse: false, ...extra})
  const whole = seconds => ({clips: [clip(0, seconds)]})
  const duration = edit => edit.clips.reduce((sum, c) => sum + length(c), 0)

  function isWhole(edit, seconds) {
    const c = edit.clips[0]
    return edit.clips.length === 1 && c.start < MIN && seconds - c.end < MIN && c.gain === 1 && !c.fadeIn && !c.fadeOut && !c.reverse
  }

  // Edit point positions on the timeline, starting with 0 and ending with the duration.
  function joins(edit) {
    const out = [0]
    for (const c of edit.clips) out.push(out[out.length - 1] + length(c))
    return out
  }

  function toSource(edit, t) {
    for (const c of edit.clips) {
      if (t <= length(c)) return c.reverse ? c.end - t : c.start + t
      t -= length(c)
    }
    const last = edit.clips[edit.clips.length - 1]
    return last ? (last.reverse ? last.start : last.end) : 0
  }

  // First place on the timeline where a source moment is heard, or null when it was cut.
  function fromSource(edit, src) {
    let at = 0
    for (const c of edit.clips) {
      if (src >= c.start && src <= c.end) return at + (c.reverse ? c.end - src : src - c.start)
      at += length(c)
    }
    return null
  }

  function split(edit, t) {
    const clips = []
    let at = 0
    for (const c of edit.clips) {
      const x = t - at
      if (x > MIN && x < length(c) - MIN) {
        const [first, second] = c.reverse
          ? [{...c, start: c.end - x}, {...c, end: c.end - x}]
          : [{...c, end: c.start + x}, {...c, start: c.start + x}]
        clips.push({...first, fadeIn: Math.min(c.fadeIn, x), fadeOut: 0}, {...second, fadeIn: 0, fadeOut: Math.min(c.fadeOut, length(second))})
      } else clips.push(c)
      at += length(c)
    }
    return {clips}
  }

  // Isolate [a, b] into whole clips, then let fn replace them.
  function region(edit, a, b, fn) {
    const parts = split(split(edit, a), b).clips
    const before = [], inside = [], after = []
    let at = 0
    for (const c of parts) {
      const middle = at + length(c) / 2
      ;(middle < a ? before : middle > b ? after : inside).push(c)
      at += length(c)
    }
    return {clips: fn(before, inside, after)}
  }

  const cut = (edit, a, b) => region(edit, a, b, (x, _, z) => [...x, ...z])
  const keep = (edit, a, b) => region(edit, a, b, (_, y) => y)
  const repeat = (edit, a, b) => region(edit, a, b, (x, y, z) => [...x, ...y, ...y.map(c => ({...c})), ...z])
  const gain = (edit, a, b, factor) => region(edit, a, b, (x, y, z) =>
    [...x, ...y.map(c => ({...c, gain: Math.min(4, c.gain * factor)})), ...z])
  const reverse = (edit, a, b) => region(edit, a, b, (x, y, z) =>
    [...x, ...y.slice().reverse().map(c => ({...c, reverse: !c.reverse, fadeIn: c.fadeOut, fadeOut: c.fadeIn})), ...z])

  // Fades act on one clip, so a region spanning several is faded on its first or last clip.
  const fadeIn = (edit, a, b) => region(edit, a, b, (x, y, z) =>
    [...x, ...y.map((c, i) => i ? c : {...c, fadeIn: length(c)}), ...z])
  const fadeOut = (edit, a, b) => region(edit, a, b, (x, y, z) =>
    [...x, ...y.map((c, i) => i < y.length - 1 ? c : {...c, fadeOut: length(c)}), ...z])

  return {whole, duration, isWhole, joins, toSource, fromSource, split, cut, keep, repeat, gain, reverse, fadeIn, fadeOut}
})()
if (typeof module !== 'undefined') module.exports = Edits
