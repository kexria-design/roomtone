// Builds small tagged audio files (headers and tags only, no sound) for the library tests.
const be32 = n => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b }
const le32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b }
const be24 = n => be32(n).subarray(1)
const synchsafe = n => Buffer.from([n >> 21 & 127, n >> 14 & 127, n >> 7 & 127, n & 127])
const swap = b => Buffer.from(b).swap16()

// Enough 0xff 0x00 and 0xff 0xe0 pairs to show whether unsynchronisation is undone properly.
const PIXELS = Buffer.from(Array.from({length: 90000}, (_, i) => i % 5 === 0 ? 255 : i % 5 === 1 ? 0 : i % 5 === 2 ? 255 : i % 5 === 3 ? 224 : i % 251))

// ---------------------------------------------------------------- ID3

function encode(text, encoding, end = false) {
  const nul = end ? '\0' : ''
  if (encoding === 0) return Buffer.from(text + nul, 'latin1')
  if (encoding === 1) return Buffer.concat([Buffer.from([255, 254]), Buffer.from(text + nul, 'utf16le')])
  if (encoding === 2) return swap(Buffer.from(text + nul, 'utf16le'))
  return Buffer.from(text + nul, 'utf8')
}

// Frames are functions of the tag version, since 2.2 names and lays some of them out differently.
const OLD_NAMES = {TIT2: 'TT2', TPE1: 'TP1', TALB: 'TAL', APIC: 'PIC', USLT: 'ULT', SYLT: 'SLT'}
const text = (id, value, encoding) => () => ({id, data: Buffer.concat([Buffer.from([encoding]), encode(value, encoding)])})
const picture = (type, data) => version => ({
  id: 'APIC',
  data: Buffer.concat([Buffer.from([1]), Buffer.from(version === 2 ? 'JPG' : 'image/jpeg\0'), Buffer.from([type]), encode('cover', 1, true), data])
})
const uslt = value => () => ({id: 'USLT', data: Buffer.concat([Buffer.from([1]), Buffer.from('eng'), encode('', 1, true), encode(value, 1)])})
const sylt = lines => () => ({
  id: 'SYLT',
  data: Buffer.concat([Buffer.from([1]), Buffer.from('eng'), Buffer.from([2, 1]), encode('', 1, true),
    ...lines.flatMap(([ms, line]) => [encode(line, 1, true), be32(ms)])])
})

function unsynchronise(bytes) {
  const out = []
  bytes.forEach((x, i) => {
    out.push(x)
    if (x === 255 && (i + 1 === bytes.length || bytes[i + 1] === 0 || bytes[i + 1] >= 224)) out.push(0)
  })
  return Buffer.from(out)
}

function id3(version, frames, {unsync = false, extended = false, plainSizes = false, sound = 300} = {}) {
  let body = Buffer.concat(frames.map(make => {
    let {id, data} = make(version)
    if (version === 2) return Buffer.concat([Buffer.from(OLD_NAMES[id]), be24(data.length), data])
    if (version === 3) return Buffer.concat([Buffer.from(id), be32(data.length), Buffer.from([0, 0]), data])
    const length = data.length
    if (unsync) data = Buffer.concat([synchsafe(length), unsynchronise(data)])
    return Buffer.concat([Buffer.from(id), (plainSizes ? be32 : synchsafe)(data.length), Buffer.from([0, unsync ? 3 : 0]), data])
  }))
  if (extended) body = Buffer.concat([version === 3 ? Buffer.concat([be32(6), Buffer.alloc(6)]) : Buffer.concat([synchsafe(6), Buffer.from([1, 0])]), body])
  if (version < 4 && unsync) body = unsynchronise(body)
  body = Buffer.concat([body, Buffer.alloc(64)])
  const flags = (unsync ? 0x80 : 0) | (extended ? 0x40 : 0)
  return Buffer.concat([Buffer.from('ID3'), Buffer.from([version, 0, flags]), synchsafe(body.length), body, Buffer.alloc(sound, 1)])
}

function id3v1(title, artist, album) {
  const b = Buffer.alloc(128)
  b.write('TAG', 0)
  b.write(title, 3)
  b.write(artist, 33)
  b.write(album, 63)
  return b
}

// ---------------------------------------------------------------- MP4

const box = (type, ...parts) => {
  const data = Buffer.concat(parts)
  return Buffer.concat([be32(data.length + 8), Buffer.from(type, 'latin1'), data])
}

function mp4({title, artist, album, albumArtist, track, lyrics, seconds = 1, moovLast = false, padding = 1000}) {
  const data = (type, value) => box('data', be32(type), be32(0), value)
  const item = (type, value) => value ? box(type, data(1, Buffer.from(value))) : Buffer.alloc(0)
  const ilst = box('ilst', item('\xa9nam', title), item('\xa9ART', artist), item('\xa9alb', album), item('aART', albumArtist), item('\xa9lyr', lyrics),
    track ? box('trkn', data(0, Buffer.from([0, 0, 0, track, 0, 9, 0, 0]))) : Buffer.alloc(0), box('covr', data(13, PIXELS)))
  const mvhd = box('mvhd', be32(0), be32(0), be32(0), be32(1000), be32(seconds * 1000), Buffer.alloc(80))
  const meta = box('meta', be32(0), box('hdlr', Buffer.alloc(25)), ilst)
  const moov = box('moov', mvhd, box('trak', Buffer.alloc(40)), box('udta', meta)), mdat = box('mdat', Buffer.alloc(padding))
  return Buffer.concat([box('ftyp', Buffer.from('M4A \0\0\0\0')), ...(moovLast ? [mdat, moov] : [moov, mdat])])
}

// ---------------------------------------------------------------- FLAC and Ogg

const pictureBlock = () => Buffer.concat([be32(3), be32(10), Buffer.from('image/jpeg'), be32(0), Buffer.alloc(16), be32(PIXELS.length), PIXELS])

function comment(fields) {
  const entries = Object.entries(fields).map(([k, v]) => Buffer.from(`${k}=${v}`))
  return Buffer.concat([le32(4), Buffer.from('test'), le32(entries.length), ...entries.flatMap(e => [le32(e.length), e])])
}

function streamInfo(seconds) {
  const b = Buffer.alloc(34)
  be24(48000 << 4).copy(b, 10)
  b.writeUInt32BE(48000 * seconds, 14)
  return b
}

const block = (type, data, last = false) => Buffer.concat([Buffer.from([type | (last ? 128 : 0)]), be24(data.length), data])

const flac = (fields, {picture = false, seconds = 1} = {}) => Buffer.concat([
  Buffer.from('fLaC'), block(0, streamInfo(seconds)), block(1, Buffer.alloc(100)), ...(picture ? [block(6, pictureBlock())] : []),
  block(4, comment(fields), true), Buffer.alloc(500, 3)
])

function oggPages(serial, packets, granule) {
  const pages = []
  for (const packet of packets) {
    const lacing = [...Array(Math.floor(packet.length / 255)).fill(255), packet.length % 255]
    for (let i = 0, at = 0; i < lacing.length; i += 255) {
      const part = lacing.slice(i, i + 255), size = part.reduce((a, b) => a + b, 0)
      const head = Buffer.alloc(27)
      head.write('OggS')
      head.writeUInt32LE(packet === packets.at(-1) ? granule : 0, 6)
      head.writeUInt32LE(serial, 14)
      head[26] = part.length
      pages.push(Buffer.concat([head, Buffer.from(part), packet.subarray(at, at + size)]))
      at += size
    }
  }
  return pages
}

function ogg(kind, fields, {picture = false, seconds = 1} = {}) {
  const all = picture && kind !== 'flac' ? {METADATA_BLOCK_PICTURE: pictureBlock().toString('base64'), ...fields} : fields
  const audio = Buffer.alloc(600, 9)
  let packets, granule = seconds * 48000
  if (kind === 'opus') {
    const head = Buffer.alloc(19)
    head.write('OpusHead')
    head.writeUInt16LE(312, 10)
    granule += 312
    packets = [head, Buffer.concat([Buffer.from('OpusTags'), comment(all)]), audio]
  } else if (kind === 'vorbis') {
    const head = Buffer.alloc(30)
    head.write('\x01vorbis')
    head.writeUInt32LE(48000, 12)
    packets = [head, Buffer.concat([Buffer.from('\x03vorbis'), comment(all)]), audio]
  } else {
    const blocks = [block(4, comment(all)), ...(picture ? [block(6, pictureBlock(), true)] : [])]
    packets = [Buffer.concat([Buffer.from('\x7fFLAC\x01\x00', 'latin1'), Buffer.from([0, blocks.length]), Buffer.from('fLaC'), block(0, streamInfo(seconds))]), ...blocks, audio]
  }
  // A second stream in the same file must not confuse the reader.
  const other = oggPages(99, [Buffer.alloc(40, 5)], 5)
  const pages = oggPages(7, packets, granule)
  return Buffer.concat([pages[0], ...other, ...pages.slice(1)])
}

module.exports = {PIXELS, text, picture, uslt, sylt, id3, id3v1, box, mp4, flac, ogg}
