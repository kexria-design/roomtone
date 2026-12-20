// Places to hear music in, and the impulse responses that put it there.
//
// Coordinates are metres from the front left floor corner: x to the right, y up, z away from the front wall.
// Every place is traced the same way: image sources of two loudspeakers give the discrete early arrivals at each ear,
// and a statistical tail carries the energy that scattering and later reflections would add. The tail level follows
// from the room volume, so the balance of direct and reverberant sound comes out of the geometry.
const Spaces = (() => {
  'use strict'

  const AIR_SPEED = 343
  const TRIM_DB = 65
  const MAX_SECONDS = 9
  // Octave bands 63 Hz to 16 kHz. Early arrivals use the upper eight; 63 Hz follows 125 Hz there.
  const BANDS = 9
  const EARLY = 8
  // Air absorption in dB per metre at 20 degrees and 50 % humidity.
  const AIR = [.0001, .0004, .0013, .0027, .0047, .0099, .0297, .105, .37]

  // ---------------------------------------------------------------- materials

  // Absorption coefficients, 63 Hz to 8 kHz.
  const MATERIALS = {
    concrete: [.01, .01, .01, .015, .02, .02, .03, .04],
    brick: [.03, .03, .03, .03, .04, .05, .07, .08],
    stone: [.02, .02, .02, .03, .03, .04, .05, .06],
    tile: [.01, .01, .01, .01, .015, .02, .02, .03],
    plaster: [.25, .22, .1, .05, .04, .06, .08, .1],
    panel: [.3, .28, .22, .17, .09, .1, .11, .12],
    boards: [.15, .15, .11, .1, .07, .06, .07, .08],
    glass: [.35, .3, .2, .15, .1, .07, .05, .05],
    metal: [.15, .12, .08, .06, .05, .05, .05, .06],
    carpet: [.02, .04, .1, .25, .42, .55, .62, .66],
    curtain: [.05, .08, .25, .45, .6, .7, .72, .75],
    clothes: [.1, .2, .45, .75, .9, .95, .95, .95],
    foam: [.2, .35, .65, .9, .95, .95, .95, .95],
    ceilingtile: [.25, .35, .45, .6, .7, .75, .72, .7],
    people: [.2, .35, .55, .8, .9, .93, .94, .95],
    seats: [.2, .3, .45, .6, .65, .7, .7, .7],
    books: [.15, .25, .35, .4, .45, .5, .55, .6],
    trim: [.2, .25, .3, .4, .5, .6, .65, .7],
    asphalt: [.02, .02, .03, .04, .05, .07, .1, .14],
    grass: [.05, .1, .2, .35, .45, .5, .55, .6],
    rock: [.02, .02, .03, .04, .06, .08, .12, .18],
    water: [.01, .01, .01, .01, .015, .02, .02, .03],
    foliage: [.9, .88, .85, .8, .75, .7, .7, .72],
    portal: [.9, .92, .95, .96, .97, .98, .98, .98],
    sky: null
  }

  // Sound reduction in dB, 63 Hz to 8 kHz, as found in buildings: mass law at the bottom, and above 1 kHz a limit set by
  // gaps, vents and neighbouring walls, which is why a tune next door stays recognisable. Peaks are [Hz, dB, Q]: panel and cavity resonances that let more through.
  const PARTITIONS = {
    partywall: {loss: [26, 30, 37, 45, 51, 55, 58, 62], peaks: [[72, 3, 4]]},
    floor: {loss: [20, 24, 32, 41, 47, 52, 56, 61], peaks: [[46, 4, 4], [92, 3, 5]]},
    door: {loss: [8, 10, 15, 21, 26, 30, 33, 38], peaks: [[105, 3, 3], [240, 3, 4]]},
    firedoor: {loss: [10, 13, 19, 27, 33, 37, 40, 45], peaks: [[82, 4, 4]]},
    clubwall: {loss: [10, 14, 22, 30, 37, 42, 46, 51], peaks: [[58, 4, 3]]},
    carbody: {loss: [4, 8, 17, 25, 31, 35, 39, 45], peaks: [[47, 6, 6], [94, 5, 9], [163, 4, 12]]},
    water: {loss: [2, 3, 7, 16, 26, 34, 42, 52], peaks: [[210, 3, 3]]}
  }

  // ---------------------------------------------------------------- places

  const groups = []
  const index = new Map()

  function group(name, ...items) {
    groups.push({name, items})
    for (const space of items) index.set(space.id, space)
  }

  function place(kind, name, note, hue, dims, source, listener, walls, options) {
    const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-')
    return {id, name, note, kind, dims, source, listener, hue, walls, ...options}
  }

  // Arguments: name, note, hue, dims, source, listener, walls (left right floor ceiling front back), options. Options:
  //   rt       decay times at 125, 500, 2000 and 8000 Hz; without it they follow from the materials
  //   spread   metres between the two speakers
  //   scatter  share of energy a surface reflects diffusely
  //   voice    speaker response: points [Hz, dB] joined by lines, peaks [Hz, dB, Q]
  //   blocked  dB the direct sound loses at the top because something is in the way
  //   echoes   extra arrivals: path in extra metres, gain against the direct sound, keep per repeat, side in degrees
  //            from straight ahead, pingpong the same but alternating, blur in seconds
  const room = (...args) => place('room', ...args)
  const open = (...args) => place('open', ...args)
  const device = (...args) => place('device', ...args)
  // dims and listener describe the room you are in, source is the spot where sound comes through, and `from` is the
  // place it is played in, with its own listener standing where the partition is.
  const beyond = (...args) => place('beyond', ...args)

  const subs = db => ({points: [[30, db - 3], [45, db], [80, db], [160, 0]]})

  const club = {
    dims: [14, 4.2, 20], source: [7, 2.6, 1.5], listener: [7.5, 1.7, 13], spread: 6, scatter: .5,
    walls: 'brick brick concrete ceilingtile panel curtain', rt: [1.1, .75, .6, .42], voice: subs(6)
  }

  group('Start here',
    room('Studio', 'Your music untouched, as it was mixed.', 210,
      [5, 2.8, 6.5], [2.5, 1.2, 1.2], [2.5, 1.2, 3.6], 'foam foam carpet foam foam foam', {bypass: true}),
    room('Small room', 'Two speakers close by, with quick reflections off plain walls.', 36,
      [3.2, 2.5, 4], [1.6, 1.1, .7], [1.75, 1.2, 2.7], 'plaster plaster carpet plaster plaster books', {
        rt: [.42, .34, .3, .25], scatter: .3}),
    room('Medium room', 'The size of a classroom, with some life in it.', 48,
      [8, 3.4, 11], [4, 1.4, 1.2], [4.3, 1.3, 5.4], 'plaster plaster boards plaster panel plaster', {
        rt: [.95, .85, .72, .5], scatter: .3}),
    room('Big room', 'A large hall with bare walls and a clear tail.', 222,
      [20, 9, 32], [10, 2, 3], [10.8, 1.6, 13], 'plaster plaster boards plaster panel plaster', {
        rt: [2.3, 2.1, 1.7, .9], scatter: .3, spread: 6}),
    open('Small echo', 'A wall about fourteen metres off answers with quick repeats.', 188,
      [16, 8, 17], [8, 1.5, 1], [8, 1.5, 3], 'sky sky grass sky sky sky', {
        echoes: [{path: 27.4, gain: .42, keep: .4, count: 6, wall: 'brick', pingpong: 28}]}),
    open('Medium echo', 'Repeats a quarter second apart from a wall forty metres away.', 262,
      [40, 12, 43], [20, 1.5, 1], [20, 1.5, 3], 'sky sky grass sky sky sky', {
        echoes: [{path: 80.6, gain: .45, keep: .48, count: 8, wall: 'brick', pingpong: 35}]}),
    open('Big echo', 'Slow repeats from a cliff ninety metres away, each duller than the last.', 286,
      [90, 30, 94], [45, 1.5, 1], [45, 1.5, 3], 'sky sky grass sky sky sky', {
        echoes: [{path: 181.8, gain: .5, keep: .56, count: 10, wall: 'rock', pingpong: 40}]}))

  group('Nights out',
    room('Nightclub', 'Big low end, a packed floor and a short dark tail.', 312,
      [14, 4.2, 20], [7, 2.6, 1.5], [7.5, 1.7, 8.5], club.walls, {
        rt: club.rt, voice: club.voice, spread: 6, scatter: .5}),
    room('VIP booth', 'Off to the side under padding, so the highs reach you second hand.', 282,
      [14, 4.2, 20], [7, 2.6, 1.5], [12.4, 1.2, 15.5], 'brick curtain concrete ceilingtile panel curtain', {
        rt: [1, .65, .5, .35], voice: subs(5), spread: 6, scatter: .5, blocked: 11}),
    room('House party', 'A crowded living room with the bass turned up.', 24,
      [5.5, 2.5, 7.5], [2.8, 1.3, .6], [3.2, 1.6, 4.6], 'plaster books people plaster plaster curtain', {
        rt: [.6, .42, .34, .26], voice: subs(4), scatter: .55}),
    room('Warehouse rave', 'Concrete and sheet metal ringing around stacked speakers.', 340,
      [28, 9, 48], [14, 2.8, 2], [14.8, 1.7, 16], 'brick brick concrete metal brick metal', {
        rt: [3.1, 2.3, 1.7, .8], voice: subs(5), spread: 12, scatter: .35}),
    room('Black box stage', 'Black curtains swallow the room and leave the speakers.', 268,
      [11, 5.5, 14], [5.5, 1.8, 2], [5.8, 1.3, 7.5], 'curtain curtain boards curtain curtain seats', {
        rt: [.8, .5, .38, .28], spread: 4.5, scatter: .4}),
    room('Arena front row', 'Right under the speakers, with the hall trailing behind.', 8,
      [75, 24, 100], [37, 7, 12], [38, 1.7, 22], 'seats seats people metal curtain seats', {
        rt: [3.4, 2.4, 1.9, .8], voice: subs(5), spread: 18, scatter: .5}),
    room('Arena back row', 'Seventy metres away, where the hall is louder than the stage.', 232,
      [75, 24, 100], [37, 9, 12], [41, 14, 84], 'seats seats people metal curtain seats', {
        rt: [3.4, 2.4, 1.9, .8], voice: subs(5), spread: 18, scatter: .5,
        echoes: [{path: 25, gain: .25, keep: .4, count: 2, wall: 'metal', side: 170, blur: .005}]}),
    open('Festival stage', 'Open field, tall speakers, and air taking the edge off the top.', 52,
      [90, 20, 120], [45, 8, 8], [47, 1.7, 45], 'sky sky grass sky sky sky', {
        voice: subs(5), spread: 18,
        echoes: [{path: 96, gain: .1, keep: .3, count: 1, wall: 'metal', side: 160, blur: .02}]}),
    open('Tent at a festival', 'Lying in your tent while the main stage plays across the field.', 78,
      [140, 20, 260], [70, 8, 6], [82, .5, 225], 'foliage foliage grass sky sky foliage', {
        voice: {points: [[30, 1], [60, 5], [160, 2], [500, 0], [1000, -2], [2000, -5], [4000, -10], [8000, -17]]},
        spread: 18, blur: .03,
        echoes: [{path: 46, gain: .18, keep: .3, count: 2, wall: 'foliage', side: 120, blur: .04}]}))

  group('Through the wall',
    beyond('Next door', 'A neighbour\'s stereo through a brick wall: bass, and hardly any words.', 30,
      [4, 2.5, 5], [2, 1.2, .05], [2.3, 1.1, 3.4], 'plaster plaster carpet plaster plaster curtain', {
        rt: [.5, .4, .35, .28], partition: 'partywall',
        from: {dims: [5, 2.5, 6], source: [2.5, 1.1, 5.2], listener: [2.6, 1.2, .3],
          walls: 'plaster books carpet plaster plaster plaster', rt: [.55, .45, .38, .3]}}),
    beyond('Upstairs bedroom', 'A party downstairs, coming up through the floorboards.', 248,
      [3.8, 2.4, 4.6], [1.8, .05, 2], [2.3, .7, 3.4], 'plaster plaster carpet plaster plaster curtain', {
        rt: [.48, .36, .3, .24], partition: 'floor',
        from: {dims: [5.5, 2.5, 7.5], source: [2.8, 1.2, .7], listener: [2.6, 2.4, 4],
          walls: 'plaster books people plaster plaster curtain', rt: [.6, .42, .34, .26], voice: subs(3)}}),
    beyond('Behind the door', 'Someone has music on in the next room with the door shut.', 18,
      [1.6, 2.5, 5.5], [.8, 1.1, .05], [.9, 1.6, 2], 'plaster plaster boards plaster plaster plaster', {
        rt: [.6, .6, .55, .42], partition: 'door',
        from: {dims: [4, 2.5, 4.5], source: [2, 1.1, 4], listener: [1.8, 1.2, .3],
          walls: 'plaster plaster carpet plaster plaster curtain', rt: [.45, .36, .3, .24]}}),
    beyond('Club bathroom', 'Tiles around you, and the dance floor thudding through the door.', 172,
      [3.6, 2.6, 5], [1.2, 1.1, .05], [1.9, 1.6, 3.2], 'tile tile tile tile tile tile', {
        rt: [1.2, 1.3, 1.05, .6], partition: 'firedoor', scatter: .2, from: club}),
    beyond('Outside the club', 'On the pavement across the street from the club wall.', 218,
      [16, 12, 30], [1, 1.6, 12], [9.5, 1.6, 16], 'brick brick asphalt sky sky sky', {
        outdoors: true, partition: 'clubwall', panel: 3, blur: .004, from: club}),
    beyond('Smoking area', 'A walled yard by the fire door, with the set still going inside.', 96,
      [7, 4, 9], [3.5, 1.2, .05], [4.4, 1.6, 4.2], 'brick brick concrete sky brick brick', {
        outdoors: true, partition: 'firedoor', blur: .004, from: club}),
    beyond('Car outside', 'A parked car with the windows up, all bass and buzzing panels.', 354,
      [14, 9, 24], [4.5, .9, 9], [6.5, 1.6, 14.5], 'brick brick asphalt sky sky sky', {
        outdoors: true, partition: 'carbody', panel: 1.6, blur: .004,
        from: {dims: [1.45, 1.2, 2.3], source: [.72, .5, 2], listener: [.5, .7, .8], spread: 1,
          walls: 'glass glass carpet trim glass seats', rt: [.16, .08, .06, .05], voice: subs(8)}}),
    beyond('Underwater', 'Your head is under and the speakers are by the pool.', 196,
      [10, 2.2, 25], [5, 2.15, 4], [5.6, 1, 9], 'tile tile tile water tile tile', {
        rt: [.6, .6, .4, .2], partition: 'water', speed: 1480, scatter: .25,
        from: {dims: [18, 6, 34], source: [6, 1.3, 2], listener: [9, .1, 8],
          walls: 'tile glass water panel tile tile', rt: [1.8, 1.7, 1.3, .7]}}))

  group('At home',
    room('Walk-in closet', 'Coats on three sides, so almost nothing comes back.', 14,
      [1.7, 2.4, 2.4], [.85, 1.4, .4], [.9, 1.5, 1.6], 'clothes clothes carpet plaster plaster clothes', {
        rt: [.2, .12, .09, .07], spread: .8}),
    room('Furnished den', 'Sofa, rug and shelves around a pair of good speakers.', 32,
      [4.5, 2.5, 5.8], [2.2, 1, .8], [2.4, 1.1, 3.6], 'books curtain carpet plaster plaster books', {
        rt: [.45, .36, .3, .24], scatter: .4}),
    device('Kitchen tiles', 'A small speaker on the worktop among tiles and steel.', 54,
      [3, 2.5, 4], [.5, 1.1, .4], [1.9, 1.6, 2.4], 'tile plaster tile plaster tile glass', {
        rt: [.5, .65, .6, .42], scatter: .35,
        voice: {points: [[60, -24], [110, -4], [160, 0], [9000, 0], [16000, -6]], peaks: [[190, 3, 2]]}}),
    device('Shower stall', 'A speaker on the shelf while tile and glass hold on to every note.', 184,
      [1, 2.2, 1.1], [.2, 1.5, .15], [.6, 1.65, .7], 'tile glass tile plaster tile tile', {
        rt: [.5, .75, .65, .4], scatter: .2,
        voice: {points: [[60, -22], [130, -2], [200, 0], [8000, 0], [16000, -8]]}}),
    room('Bare apartment', 'Moving day: hard floor, empty walls and a slight flutter.', 44,
      [4.6, 2.6, 6.4], [2.3, 1.1, .8], [2.6, 1.5, 4.2], 'plaster plaster boards plaster glass plaster', {
        rt: [.85, 1.1, 1, .65], scatter: .12}),
    room('Wooden loft', 'Boards overhead and underfoot warm up the middle.', 28,
      [6.5, 3.4, 10], [3.2, 1.1, 1.2], [3.5, 1.2, 5], 'brick panel boards panel panel books', {
        rt: [.6, .65, .6, .42], scatter: .4}),
    room('Basement gym', 'Low concrete ceiling, rubber floor, bass gathering in the corners.', 140,
      [7, 2.4, 11], [3.5, 1.9, .5], [4, 1.5, 6], 'concrete glass carpet concrete concrete concrete', {
        rt: [1.3, .9, .6, .4], voice: subs(3), scatter: .3}),
    device('Phone in a mug', 'A phone dropped in a mug, loud in one narrow band.', 160,
      [4, 2.5, 5], [1.6, .85, 1.1], [1.9, 1.25, 1.9], 'plaster plaster boards plaster plaster curtain', {
        rt: [.5, .45, .4, .3],
        voice: {points: [[150, -48], [300, -26], [500, -9], [800, 0], [3000, 0], [7000, -4], [12000, -14]],
          peaks: [[720, 11, 5], [2150, 7, 6], [3600, 4, 7]]}}))

  group('Live rooms',
    room('Vocal booth', 'Foam on every side: dry, close and a little boxy.', 4,
      [1.8, 2.3, 2.2], [.9, 1.4, .4], [.95, 1.4, 1.4], 'foam foam carpet foam foam foam', {
        rt: [.18, .1, .08, .06], spread: .8}),
    room('Drum room', 'Hard floor and angled walls give drums a quick bright bloom.', 42,
      [6.2, 3.6, 7.5], [3.1, 1, 1.5], [3.4, 1.5, 4.2], 'panel panel boards plaster brick panel', {
        rt: [.5, .6, .58, .42], scatter: .55}),
    room('Jazz cellar', 'Brick vault, small tables, the band three metres away.', 22,
      [5.5, 2.7, 12], [2.7, 1.3, 1.5], [3.1, 1.2, 4.6], 'brick brick people brick brick brick', {
        rt: [.8, .62, .5, .36], scatter: .5}),
    room('Listening bar', 'Big horns, low voices and soft walls in a narrow room.', 350,
      [4.2, 2.7, 9], [2.1, 1.2, .7], [2.3, 1.1, 4], 'books panel carpet panel panel curtain', {
        rt: [.5, .38, .32, .25], scatter: .5, spread: 2.6,
        voice: {points: [[40, 0], [80, 2], [200, 1], [1000, 0], [9000, 0], [16000, -2]]}}),
    room('Vinyl kissaten', 'A Tokyo coffee shop, shelves of records and one pair of old speakers.', 20,
      [3.4, 2.5, 7], [1.7, 1.3, .6], [1.9, 1.1, 3.8], 'books books boards panel books curtain', {
        rt: [.42, .32, .28, .2], scatter: .6, spread: 2.2,
        voice: {points: [[30, -10], [55, 0], [90, 2], [250, 1], [1500, 1], [6000, 0], [10000, -4], [16000, -12]]}}),
    room('Recital room', 'Wood panels and a small audience, clear and gently live.', 64,
      [10, 6, 16], [5, 1.4, 2.5], [5.4, 1.3, 8], 'panel panel seats plaster panel panel', {
        rt: [1.2, 1.1, .95, .6], scatter: .45, spread: 3}),
    room('Chamber hall', 'A shoebox hall where the side walls widen the sound.', 206,
      [14, 10, 28], [7, 1.6, 3.5], [7.6, 1.4, 12], 'plaster plaster seats plaster panel plaster', {
        rt: [1.8, 1.65, 1.4, .8], scatter: .45, spread: 4}),
    room('Concert hall', 'Two seconds of even reverberation from the middle of the stalls.', 40,
      [24, 17, 46], [12, 2, 5], [12.8, 1.4, 19], 'plaster plaster seats plaster panel plaster', {
        rt: [2.3, 2.05, 1.7, .9], scatter: .5, spread: 7}),
    room('Opera balcony', 'High up under velvet, looking down at the stage.', 358,
      [24, 18, 34], [12, 2, 4], [15, 11, 26], 'seats seats people plaster curtain curtain', {
        rt: [1.7, 1.35, 1.1, .7], scatter: .6, spread: 7, blocked: 2}))

  group('Stone and concrete',
    room('Stone chapel', 'A small stone nave that holds each chord for about three seconds.', 234,
      [8, 9, 18], [4, 1.6, 2.5], [4.4, 1.5, 8], 'stone stone stone boards stone stone', {
        rt: [3, 2.9, 2.2, 1], scatter: .35, spread: 3}),
    room('Cathedral', 'Six seconds of stone, lows lasting longest, highs fading into the air.', 258,
      [26, 26, 92], [13, 2, 14], [14, 1.6, 25], 'stone stone stone stone stone stone', {
        rt: [7.6, 6.4, 4, 1.25], scatter: .5, spread: 6}),
    room('Empty cistern', 'A flooded chamber under a dome, and echoes that will not leave.', 178,
      [24, 9, 24], [12, 1.6, 6], [12.8, 1.6, 12.5], 'concrete concrete water concrete concrete concrete', {
        rt: [9.5, 8, 4.4, 1.25], scatter: .3,
        echoes: [{path: 17, gain: .5, keep: .62, count: 8, wall: 'concrete', side: 60, blur: .004}]}),
    room('Empty pool', 'A drained tiled basin, bright and full of quick reflections.', 190,
      [10, 5.5, 25], [5, 1.3, 2.5], [5.6, 1.6, 10], 'tile tile tile concrete tile tile', {
        rt: [3.4, 3.3, 2.6, 1.1], scatter: .18}),
    room('Stairwell', 'Bare concrete going up four floors, with flutter between the walls.', 70,
      [3, 13, 5.5], [1.5, 1.2, .8], [1.8, 2.8, 3.6], 'concrete concrete concrete concrete concrete concrete', {
        rt: [2.7, 2.6, 2.1, 1.05], scatter: .25,
        echoes: [{path: 6, gain: .3, keep: .78, count: 14, wall: 'concrete', pingpong: 80},
          {path: 21, gain: .22, keep: .55, count: 4, wall: 'concrete', blur: .003}]}),
    room('Train tunnel', 'A long tube that carries sound along and smears it.', 226,
      [5.5, 5.5, 220], [2.7, 1.5, 90], [3, 1.6, 101], 'brick brick concrete brick portal portal', {
        rt: [4.6, 3.8, 2.5, 1], scatter: .22, tube: true}),
    room('Subway platform', 'Tiled vault, open track bed and dark tunnel mouths at both ends.', 200,
      [13, 5.5, 110], [5, 2.6, 42], [4, 1.6, 52], 'tile tile concrete tile portal portal', {
        rt: [2.6, 2.2, 1.7, .85], scatter: .4, tube: true,
        voice: {points: [[50, -12], [90, 0], [8000, 0], [16000, -6]]}}),
    room('Parking garage', 'Low slab overhead, hard floor, echoes sliding off between pillars.', 82,
      [32, 2.7, 55], [14, 1.2, 14], [15, 1.6, 21], 'concrete concrete concrete concrete concrete portal', {
        rt: [3, 2.5, 1.9, .95], scatter: .45}),
    room('Aircraft hangar', 'An enormous steel shell with a slow, heavy tail.', 212,
      [62, 18, 80], [31, 2, 16], [32.5, 1.7, 30], 'metal metal concrete metal metal metal', {
        rt: [6.2, 4.9, 3.2, 1.1], scatter: .35, spread: 6,
        echoes: [{path: 100, gain: .16, keep: .35, count: 2, wall: 'metal', side: 175, blur: .008}]}),
    room('Dreamscape', 'Nowhere real: a vast soft space with slow crossing echoes.', 276,
      [50, 30, 70], [25, 3, 14], [26, 3, 30], 'stone stone stone stone stone stone', {
        rt: [6.5, 7, 5.5, 2.8], vacuum: true, scatter: .8, spread: 12,
        echoes: [{path: 206, gain: .4, keep: .47, count: 6, wall: 'stone', pingpong: 75, blur: .03}]}))

  group('Public spaces',
    room('School corridor', 'Lockers and lino, and a long hard line of reflections.', 100,
      [2.6, 2.9, 42], [1.3, 1.5, 12], [1.5, 1.6, 19], 'metal plaster boards plaster plaster glass', {
        rt: [1.5, 1.7, 1.4, .8], scatter: .2, tube: true,
        echoes: [{path: 38, gain: .16, keep: .35, count: 2, wall: 'plaster', side: 180, blur: .003}]}),
    room('Library stacks', 'Shelves of paper on both sides soak up the highs.', 34,
      [2.4, 3.2, 12], [1.2, 1.5, 1], [1.35, 1.6, 5.2], 'books books carpet ceilingtile plaster books', {
        rt: [.65, .48, .4, .3], scatter: .7}),
    room('Lecture theatre', 'Raked seats and a wooden front wall, tuned for speech.', 208,
      [14, 6, 16], [7, 2.2, 1], [7.6, 2.6, 8.5], 'panel panel seats ceilingtile panel ceilingtile', {
        rt: [1, .85, .75, .5], scatter: .4, spread: 5}),
    room('Museum atrium', 'Glass roof and polished floor, so every sound hangs in the air.', 46,
      [22, 15, 30], [11, 1.8, 5], [11.8, 1.6, 14], 'stone stone stone glass stone glass', {
        rt: [2.6, 3.2, 2.6, 1.1], scatter: .35, spread: 4}),
    room('Station concourse', 'Ceiling speakers in a vast hall, blurred before they reach you.', 220,
      [42, 17, 85], [20, 7, 30], [22, 1.6, 43], 'stone glass stone glass stone stone', {
        rt: [4, 3.6, 2.7, 1.1], scatter: .5, spread: 10,
        voice: {points: [[50, -14], [100, -2], [200, 0], [7000, 0], [12000, -8]]}}),
    room('Indoor court', 'A sports hall: hard floor, high roof and a slap off the far wall.', 26,
      [19, 8.5, 34], [9.5, 2.5, 2], [10.4, 1.7, 14], 'brick brick boards metal brick brick', {
        rt: [3.1, 2.8, 2.1, .95], scatter: .25, spread: 5}),
    room('Ice rink', 'Cold hard ice below and a long metal roof above.', 194,
      [34, 10, 66], [17, 5, 6], [18.4, 1.7, 24], 'glass glass water metal glass seats', {
        rt: [3.3, 3.2, 2.5, 1], scatter: .3, spread: 10}))

  group('Open air',
    open('Garden patio', 'One house wall behind the speakers, then lawn and sky.', 112,
      [12, 5, 15], [6, 1, .6], [6.4, 1.2, 4], 'sky foliage concrete sky brick foliage', {scatter: .3, blur: .004}),
    open('Brick courtyard', 'Four brick walls and no roof, so the sound climbs out.', 16,
      [13, 12, 17], [6.5, 1.4, 1.5], [7.2, 1.6, 8], 'brick brick concrete sky brick brick', {scatter: .35, blur: .006}),
    open('Back alley', 'Two close walls bat the sound back and forth.', 62,
      [3.2, 14, 40], [1.6, 1.3, 9], [1.8, 1.6, 14], 'brick brick asphalt sky sky brick', {scatter: .25, blur: .003}),
    open('Under a bridge', 'Concrete above and to the sides, open at both ends.', 198,
      [16, 5.5, 22], [7, 1.3, 7], [8, 1.6, 13], 'concrete concrete concrete concrete sky sky', {scatter: .35, blur: .005}),
    open('Rooftop', 'Nothing around but sky and a tower across the street.', 246,
      [18, 10, 22], [9, 1.3, 2], [9.6, 1.6, 6.5], 'sky sky concrete sky sky sky', {
        echoes: [{path: 58, gain: .13, keep: .2, count: 1, wall: 'glass', side: 155, blur: .003},
          {path: 141, gain: .05, keep: .2, count: 1, wall: 'brick', side: -70, blur: .006}]}),
    open('Amphitheatre', 'Stone steps rise around you and send back a soft chirp.', 38,
      [60, 18, 60], [30, 1.6, 12], [31.5, 5, 28], 'sky sky stone sky stone sky', {
        spread: 6, blur: .003, steps: {rows: 26, pitch: .75, strength: .5}}),
    open('Stadium seats', 'Up in the stand, the far side answering half a second late.', 136,
      [130, 35, 190], [65, 9, 60], [69, 14, 125], 'seats seats grass sky seats seats', {
        voice: subs(4), spread: 24, scatter: .6, blur: .025,
        echoes: [{path: 165, gain: .3, keep: .35, count: 2, wall: 'concrete', side: 20, blur: .02}]}),
    open('Across the yard', 'A neighbour\'s garden speakers, thirty metres off and past a fence.', 88,
      [24, 8, 38], [10, 1, 3], [13, 1.5, 32], 'foliage sky grass sky brick brick', {
        scatter: .4, blur: .006, spread: 2, blocked: 10}),
    open('Forest clearing', 'Trunks scatter faint taps of sound and the moss eats the rest.', 126,
      [44, 18, 44], [21, 1.2, 15], [22.5, 1.5, 22], 'sky sky grass sky sky sky', {trees: {count: 220, strength: .55}}),
    open('Across the lake', 'Music from the other shore, softened by the air and sliding over the water.', 204,
      [180, 30, 320], [90, 2, 20], [94, 1.7, 290], 'sky sky water sky foliage foliage', {
        spread: 6, blur: .05, echoes: [{path: 300, gain: .16, keep: .2, count: 1, wall: 'rock', side: 140, blur: .07}]}),
    open('Canyon rim', 'Rock walls across the gap throw the music back, late and dull.', 12,
      [120, 60, 120], [60, 1.2, 100], [60, 1.6, 109], 'sky sky rock sky sky sky', {
        echoes: [{path: 220, gain: .36, keep: .42, count: 5, wall: 'rock', pingpong: 65, blur: .018},
          {path: 395, gain: .17, keep: .4, count: 3, wall: 'rock', side: -30, blur: .035}]}))

  group('Small speakers',
    room('Car stereo', 'Door speakers in a small padded cabin that swells the bass.', 2,
      [1.45, 1.2, 2.3], [.72, .45, .35], [.4, .95, 1.1], 'glass glass carpet trim glass seats', {
        rt: [.16, .09, .06, .05], scatter: .5, spread: 1.2, omni: true,
        voice: {points: [[30, 2], [50, 6], [90, 4], [200, 0], [12000, 0], [16000, -2]], peaks: [[125, 3, 4]]}}),
    device('Pocket radio', 'One tiny paper cone: no bass, no air, plenty of nose.', 50,
      [4, 2.5, 5], [1.8, .9, 1], [2, 1.2, 2.1], 'plaster plaster carpet plaster plaster curtain', {
        rt: [.45, .36, .3, .24],
        voice: {points: [[90, -44], [180, -22], [320, -6], [500, 0], [3200, 0], [4500, -9], [7000, -26], [12000, -48]],
          peaks: [[430, 6, 3], [1150, 4, 3], [2700, 6, 4]]}}),
    device('Old television', 'A side-firing oval speaker in a wooden set by the wall.', 216,
      [4.5, 2.5, 5.5], [1.2, .8, .4], [2.5, 1.1, 3.2], 'plaster books carpet plaster plaster curtain', {
        rt: [.45, .38, .32, .25],
        voice: {points: [[60, -28], [110, -9], [170, 0], [5000, 0], [8000, -10], [13000, -30]],
          peaks: [[165, 5, 3], [900, -3, 2], [3100, 4, 3]]}}),
    device('Laptop on a desk', 'Thin little drivers bouncing off the desk below the screen.', 224,
      [3.4, 2.5, 4], [1.6, .78, .7], [1.7, 1.2, 1.3], 'plaster plaster carpet plaster plaster books', {
        mono: false, spread: .28, rt: [.4, .34, .3, .24],
        voice: {points: [[90, -38], [180, -18], [320, -4], [500, 0], [12000, 0], [16000, -5]],
          peaks: [[620, 3, 3], [3800, 4, 3], [9000, 3, 4]]}}),
    device('Gramophone', 'A horn and a steel needle, everything squeezed into the middle.', 36,
      [5, 3, 6], [2.5, 1.2, .8], [2.7, 1.3, 3], 'panel books boards plaster panel curtain', {
        rt: [.6, .5, .42, .3],
        voice: {points: [[80, -44], [160, -20], [280, -3], [400, 0], [2600, 0], [4000, -10], [7000, -34]],
          peaks: [[390, 5, 5], [780, 4, 6], [1500, 4, 6], [2400, 3, 6]]}}))

  // ---------------------------------------------------------------- helpers

  const clamp = (x, low, high) => Math.min(high, Math.max(low, x))
  const between = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
  const bandOf = hz => Math.log2(Math.max(hz, 1) / 62.5)
  function lerpAt(values, position) {
    const p = clamp(position, 0, values.length - 1), i = Math.min(values.length - 2, Math.floor(p))
    return values[i] + (values[i + 1] - values[i]) * (p - i)
  }

  function random(seed) {
    let s = seed | 0 || 1
    return () => {
      s ^= s << 13; s ^= s >>> 17; s ^= s << 5
      return (s >>> 0) / 4294967296
    }
  }
  function hash(text) {
    let h = 2166136261
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619)
    return h
  }

  // ---------------------------------------------------------------- FFT

  const plans = new Map()
  function plan(size) {
    let p = plans.get(size)
    if (p) return p
    const cos = new Float64Array(size / 2), sin = new Float64Array(size / 2)
    for (let i = 0; i < size / 2; i++) {
      cos[i] = Math.cos(2 * Math.PI * i / size)
      sin[i] = -Math.sin(2 * Math.PI * i / size)
    }
    const order = new Uint32Array(size), bits = Math.log2(size)
    for (let i = 1; i < size; i++) order[i] = order[i >> 1] >> 1 | (i & 1) << bits - 1
    p = {cos, sin, order}
    plans.set(size, p)
    return p
  }

  // In place radix 2 transform with the first two passes merged. Swapping re and im gives the unscaled inverse.
  function fft(re, im) {
    const n = re.length, {cos, sin, order} = plan(n)
    for (let i = 0; i < n; i++) {
      const j = order[i]
      if (j > i) {
        let t = re[i]; re[i] = re[j]; re[j] = t
        t = im[i]; im[i] = im[j]; im[j] = t
      }
    }
    for (let i = 0; i < n; i += 4) {
      const ar = re[i] + re[i + 1], ai = im[i] + im[i + 1], br = re[i] - re[i + 1], bi = im[i] - im[i + 1]
      const cr = re[i + 2] + re[i + 3], ci = im[i + 2] + im[i + 3], dr = re[i + 2] - re[i + 3], di = im[i + 2] - im[i + 3]
      re[i] = ar + cr; im[i] = ai + ci; re[i + 2] = ar - cr; im[i + 2] = ai - ci
      re[i + 1] = br + di; im[i + 1] = bi - dr; re[i + 3] = br - di; im[i + 3] = bi + dr
    }
    for (let half = 4; half < n; half *= 2) {
      const step = n / (2 * half)
      for (let start = 0; start < n; start += 2 * half) {
        for (let i = start, j = start + half, k = 0; i < start + half; i++, j++, k += step) {
          const wr = cos[k], wi = sin[k]
          const tr = re[j] * wr - im[j] * wi, ti = re[j] * wi + im[j] * wr
          re[j] = re[i] - tr; im[j] = im[i] - ti
          re[i] += tr; im[i] += ti
        }
      }
    }
  }
  const powerOfTwo = n => 2 ** Math.ceil(Math.log2(n))

  // ---------------------------------------------------------------- geometry and decay

  const wallList = space => space.walls.split(' ').map(name => MATERIALS[name])

  // Where everything is once size and distance are applied. Nobody leaves the scene: `far` is how much further away the
  // source should still be than the scene allows. It dulls what comes straight from it through longer air, lowers the direct sound and, less so, the first reflections.
  function layout(space, {size = 100, distance = 100} = {}) {
    const scale = clamp(size, 50, 200) / 100, stretch = clamp(distance, 50, 200) / 100
    const dims = space.dims.map(x => x * scale)
    const source = space.source.map(x => x * scale), listener = space.listener.map(x => x * scale)
    const at = {dims, source, listener, scale, stretch, far: 1}
    if (stretch === 1) return at
    const delta = listener.map((x, i) => x - source[i])
    const full = between(listener, source), flat = Math.hypot(delta[0], delta[2]), wanted = full * stretch
    // People and speakers stay at their height unless one is mostly above the other.
    const level = flat > .5 * full
    const along = level ? [delta[0] / flat, 0, delta[2] / flat] : delta.map(x => x / full)
    const move = level
      ? Math.sqrt(Math.max(wanted ** 2 - delta[1] ** 2, (flat * .25) ** 2)) - flat
      : wanted - full
    const slide = (point, direction, length) => {
      let free = length
      for (let axis = 0; axis < 3; axis++) {
        const d = direction[axis]
        if (!d) continue
        const margin = Math.min(.25 * scale, dims[axis] * .12)
        const room = d > 0 ? dims[axis] - margin - point[axis] : point[axis] - margin
        free = Math.min(free, Math.max(0, room) / Math.abs(d))
      }
      direction.forEach((d, i) => { point[i] += d * free })
      return free
    }
    if (move <= 0) along.forEach((d, i) => { listener[i] += d * move })
    else {
      const moved = slide(listener, along, move)
      if (space.kind !== 'beyond') slide(source, along.map(d => -d), move - moved)
    }
    at.far = Math.max(1, wanted / between(listener, source))
    return at
  }

  // Loss per bounce as an exponent, -ln(1 - absorption), for each band. null is open air.
  const exponents = alpha => alpha && [...alpha, alpha[7]].map(a => -Math.log(1 - a))

  // Decay time per octave band from Eyring's formula. A stated rt is met by scaling all walls together, so a larger
  // version of the same place keeps its surfaces and rings longer.
  function acoustics(spec, scale, tone) {
    const [w, h, l] = spec.dims, areas = [h * l, h * l, w * l, w * l, w * h, w * h]
    const volume = w * h * l, surface = areas.reduce((a, b) => a + b)
    const speed = spec.speed || AIR_SPEED
    const walls = wallList(spec).map(exponents)
    const airLoss = AIR.map(db => spec.speed || spec.vacuum ? 1e-9 : db)
    const airTime = airLoss.map(db => 60 / (speed * db))
    const sabine = 55.3 * volume / (speed * surface)
    const rt = []
    for (let b = 0; b < BANDS; b++) {
      const mean = walls.reduce((sum, wall, i) => sum + areas[i] * (wall ? wall[b] : 3), 0) / surface
      let loss = mean
      if (spec.rt) {
        // Stated at 125, 500, 2000 and 8000 Hz, air included; take the air out to get the walls.
        const stated = Math.exp(lerpAt(spec.rt.map(Math.log), (Math.min(b, 7) - 1) / 2)) * (b ? 1 : 1.08)
        loss = sabine * Math.max(1 / stated - 1 / airTime[Math.min(b, 7)], .1 / stated)
      }
      // Brighter means harder surfaces: less loss at the top and slightly more at the bottom.
      loss *= 2 ** (-tone / 100 * clamp((b - 2.5) / 4, -.35, 1))
      for (const wall of walls) if (wall) wall[b] *= loss / mean
      rt.push(Math.max(.03, 1 / (loss / (sabine * scale) + 1 / airTime[b])))
    }
    return {walls, rt, airLoss, speed, volume: volume * scale ** 3, freePath: 4 * volume / surface * scale}
  }

  // ---------------------------------------------------------------- ears and speakers

  // Spherical head (Brown and Duda): level at an ear relative to a source straight ahead, by cosine to the ear axis.
  const EAR = .105
  const HEAD_STEPS = 64
  const head = Array.from({length: HEAD_STEPS + 1}, (_, i) => {
    const strength = angle => 1.05 + .95 * Math.cos(angle * 1.2)
    return Float64Array.from({length: EARLY}, (_, b) => {
      const ratio = 125 * 2 ** b / (2 * 624)
      const level = angle => 1 + (strength(angle) * ratio) ** 2
      return Math.sqrt(level(Math.acos(1 - 2 * i / HEAD_STEPS)) / level(Math.PI / 2))
    })
  })
  // The outer ear dulls what comes from behind.
  const BEHIND = [0, 0, 0, .05, .12, .25, .35, .4]
  const headDiffuse = Array.from({length: EARLY}, (_, b) =>
    head.reduce((sum, row) => sum + row[b] ** 2, 0) / head.length * (1 - BEHIND[b] / 2))
  // Loudspeakers beam: share of the pattern that turns from a sphere into a cardioid, by band.
  const BEAM = [0, .1, .22, .36, .5, .62, .74, .82]

  // Two speakers either side of the source, square to the line towards the listener.
  function speakers(at, spec) {
    const {source, listener, dims} = at
    const dx = listener[0] - source[0], dz = listener[2] - source[2], flat = Math.hypot(dx, dz)
    const across = flat > .05 ? [-dz / flat, 0, dx / flat] : [-1, 0, 0]
    const half = (spec.spread ?? Math.min(between(spec.source, spec.listener) * .9, 2.4)) * at.scale / 2
    return [1, -1].map(side => [source.map((x, i) =>
      clamp(x + across[i] * half * side, Math.min(.02, x), Math.max(dims[i] - .02, x)))])
  }

  // Frequency response in dB of the speaker and whatever it plays through.
  function response(voices, tone) {
    return frequency => {
      const hz = Math.max(frequency, 1)
      // Nothing plays to 0 Hz.
      let db = -10 * Math.log10(1 + (26 / hz) ** 4)
      db += tone / 100 * 1.25 * clamp(Math.log2(hz / 1000), -4.5, 4)
      for (const {points, peaks} of voices) {
        if (points) {
          let i = 0
          while (i < points.length - 2 && points[i + 1][0] < hz) i++
          const [f0, d0] = points[i], [f1, d1] = points[i + 1]
          db += d0 + (d1 - d0) * clamp(Math.log(hz / f0) / Math.log(f1 / f0), 0, 1)
        }
        for (const [f, gain, q] of peaks || []) db += gain / (1 + (q * (hz / f - f / hz)) ** 2)
      }
      return Math.max(db, -110)
    }
  }

  // ---------------------------------------------------------------- spectra

  // Windowed sinc for fractional delays; the peak sits on the fourth tap.
  const TAPS = 8, PHASES = 64
  const sinc = Array.from({length: PHASES + 1}, (_, p) => Float64Array.from({length: TAPS}, (_, i) => {
    const x = i - 3 - p / PHASES
    return (x ? Math.sin(Math.PI * x) / (Math.PI * x) : 1) * Math.cos(Math.PI * x / 9) ** 2
  }))

  // Raised cosine band weights over the positive bins. They add up to one at every frequency.
  function bandWeights(size, rate) {
    const at = new Uint8Array(size / 2 + 1), part = new Float64Array(size / 2 + 1)
    for (let k = 0; k <= size / 2; k++) {
      const p = clamp(bandOf(k * rate / size) - 1, 0, EARLY - 1), i = Math.min(EARLY - 2, Math.floor(p))
      at[k] = i
      part[k] = .5 - .5 * Math.cos(Math.PI * (p - i))
    }
    return {at, part}
  }

  // Minimum phase impulse response with the given magnitude, so that filtering never smears backwards in time.
  function minimumPhase(decibels, rate) {
    const size = powerOfTwo(rate * .12), re = new Float64Array(size), im = new Float64Array(size)
    for (let k = 0; k <= size / 2; k++) re[k] = re[(size - k) % size] = decibels(k * rate / size) * Math.LN10 / 20
    fft(re, im)
    for (let i = 0; i < size; i++) {
      re[i] *= (i === 0 || i === size / 2 ? 1 : i < size / 2 ? 2 : 0) / size
      im[i] = 0
    }
    fft(re, im)
    for (let k = 0; k < size; k++) {
      const m = Math.exp(re[k]) / size
      re[k] = m * Math.cos(im[k]); im[k] = m * Math.sin(im[k])
    }
    fft(im, re)
    const fade = size >> 2
    for (let i = size - fade; i < size; i++) re[i] *= (size - i) / fade
    return re
  }

  // ---------------------------------------------------------------- tracing

  // Impulse responses from each input (a list of positions fed with the same signal) to two ears, or with ears: false
  // to a single point. Outputs come in pairs that travel as the real and imaginary parts of one array.
  function trace(spec, {at, inputs, ears = true, through, tone = 0, rate, seed, trim = TRIM_DB}) {
    const {dims, source, listener, scale} = at
    const enclosed = spec.kind !== 'open' && !spec.outdoors
    const room = acoustics(spec, scale, tone), {speed, freePath, volume} = room
    const decibels = response([spec.voice || {}, through || {}], tone)
    const scatter = spec.scatter ?? .35
    const scatterAt = band => scatter * clamp(.35 + band * .18, .35, 1.3)
    const airGain = (b, path) => 10 ** (-room.airLoss[b + 1] * path / 20)
    const perBand = make => Float64Array.from({length: EARLY}, (_, b) => make(b))
    const roll = random(hash(seed)), jitter = random(hash(seed) ^ 0x5bd1e995)

    // Unit vectors, x and z only. You face the music.
    const facing = [source[0] - listener[0], source[2] - listener[2]], flat = Math.hypot(...facing)
    if (flat < .05) { facing[0] = 0; facing[1] = -1 } else { facing[0] /= flat; facing[1] /= flat }
    const right = [-facing[1], facing[0]]

    const nearest = Math.min(...inputs.flat().map(p => between(p, listener)))
    const origin = nearest / speed
    // Distance at which echo gains are stated, so moving away leaves the echoes alone and weakens the direct sound.
    const reference = between(source, listener) * at.far / at.stretch

    // Specular images hand over to the statistical tail around the mixing time. Small rooms are traced for longer,
    // because there the individual modes are what you hear.
    let mix = 0
    if (enclosed) {
      mix = clamp(.003 * Math.sqrt(volume), .03, .3) + (volume < 60 ? .03 : 0)
      mix = Math.min(Math.max(mix, origin + 2 * freePath / speed), origin + .35)
      mix = Math.min(mix, Math.cbrt(4500 * volume / 4.19) / speed)
      mix = Math.max(mix, origin + .006)
    }
    const specularAt = t => Math.cos(Math.PI / 2 * clamp((t / mix - .55) / .45, 0, 1))

    const arrivals = []   // [input, x, y, z towards the arrival, path, gains]
    images()
    for (const echo of spec.echoes || []) addEcho(echo)
    if (spec.trees) addTrees(spec.trees)
    if (spec.steps) addSteps(spec.steps)

    // The room mirrored in its walls again and again.
    function images() {
      const limit = enclosed ? mix * speed : Infinity, most = enclosed ? 400 : 14
      const range = axis => {
        const near = room.walls[axis * 2], far = room.walls[axis * 2 + 1]
        const count = enclosed ? Math.ceil(limit / dims[axis]) + 1 : most
        return [near ? (far ? -count : -1) : 0, far ? (near ? count : 1) : 0]
      }
      const mirror = (n, axis, p) => n * dims[axis] + (n & 1 ? dims[axis] - p : p) - listener[axis]
      const [x0, x1] = range(0), [y0, y1] = range(1), [z0, z1] = range(2)
      const loss = new Float64Array(EARLY)
      for (let ny = y0; ny <= y1; ny++) for (let nx = x0; nx <= x1; nx++) for (let nz = z0; nz <= z1; nz++) {
        const order = Math.abs(nx) + Math.abs(ny) + Math.abs(nz)
        if (order > most) continue
        // Real rooms are never perfectly square: later images drift off the grid, which breaks up metallic ringing.
        const drift = Math.min(Math.max(order - 1, 0), 5) * .024
        const jx = (jitter() - .5) * drift * dims[0], jy = (jitter() - .5) * drift * dims[1]
        const jz = (jitter() - .5) * drift * Math.min(dims[2], freePath * 2)
        let lost = false
        inputs.forEach((points, input) => {
          for (const p of points) {
            const x = mirror(nx, 0, p[0]) + jx, y = mirror(ny, 1, p[1]) + jy, z = mirror(nz, 2, p[2]) + jz
            const path = Math.max(.12, Math.hypot(x, y, z))
            if (path > limit) continue
            if (!lost) {
              lost = true
              loss.fill(0)
              ;[nx, ny, nz].forEach((n, axis) => {
                const near = n > 0 ? n >> 1 : (1 - n) >> 1, far = n > 0 ? (n + 1) >> 1 : -n >> 1
                for (let b = 0; b < EARLY; b++) {
                  if (near) loss[b] += near * room.walls[axis * 2][b + 1] / 2
                  if (far) loss[b] += far * room.walls[axis * 2 + 1][b + 1] / 2
                }
              })
              // With open sky above, every wall also throws part of the sound upwards for good.
              const escape = enclosed || room.walls[3] ? 1 : .8 ** (Math.abs(nx) + Math.abs(nz))
              for (let b = 0; b < EARLY; b++) loss[b] = Math.exp(-loss[b]) * escape
            }
            if (!enclosed && Math.max(loss[0], loss[2], loss[4]) / path < 1.5e-3 / nearest) continue
            // Direction the sound left the speaker in, folded back into the real room, against where it points.
            const ax = listener[0] - p[0], ay = listener[1] - p[1], az = listener[2] - p[2]
            const aim = points.length > 1 || spec.omni ? 1
              : ((nx & 1 ? x : -x) * ax + (ny & 1 ? y : -y) * ay + (nz & 1 ? z : -z) * az) / (path * Math.hypot(ax, ay, az) || 1)
            const level = (order ? (enclosed ? specularAt(path / speed) / Math.sqrt(at.far) : 1) : 1 / at.far) / path / points.length
            const gains = perBand(b => {
              const blocked = !order && spec.blocked ? 10 ** (-spec.blocked * (b + 1) / EARLY / 10) : 1
              const kept = enclosed && order ? Math.exp(-scatterAt(b + 1) * path / freePath / 2) : 1
              return level * blocked * kept * loss[b] * airGain(b, path * at.far) * (1 - BEAM[b] * (1 - aim) / 2)
            })
            if (enclosed || !order) arrivals.push([input, x, y, z, path, gains])
            else spray(input, x, y, z, path, gains, (spec.blur || 0) * Math.sqrt(order), 1 - (1 - scatter) ** order, order > 3 ? 5 : 14)
          }
        })
      }
    }

    // Rough surfaces answer with a short burst rather than one clean copy.
    function spray(input, x, y, z, path, gains, blur, share, copies = 14) {
      if (!blur) return arrivals.push([input, x, y, z, path, gains])
      arrivals.push([input, x, y, z, path, gains.map(g => g * Math.sqrt(1 - share))])
      const lags = Array.from({length: copies}, () => -Math.log(1 - .98 * roll()))
      const total = Math.hypot(...lags.map(lag => Math.exp(-lag / 2)))
      const turn = () => (roll() - .5) * .8 * path
      for (const lag of lags) {
        const level = Math.sqrt(share) * Math.exp(-lag / 2) / total * (roll() < .5 ? -1 : 1)
        arrivals.push([input, x + turn(), y + turn() * .4, z + turn(), path + lag * blur * speed, gains.map(g => g * level)])
      }
    }

    // Echoes that the shoebox cannot produce: far walls, domes, stair flights, cliffs.
    function addEcho(echo) {
      const wall = exponents(MATERIALS[echo.wall])
      for (let n = 1; n <= echo.count; n++) {
        const travel = n * echo.path * scale, path = nearest + travel
        const angle = (echo.pingpong ? (n & 1 ? 1 : -1) * echo.pingpong : echo.side || 0) * Math.PI / 180
        const gains = perBand(b =>
          echo.gain * echo.keep ** (n - 1) / reference * Math.exp(-n * wall[b + 1] / 2) * airGain(b, path * at.far))
        inputs.forEach((_, input) => {
          const turn = angle + (input - (inputs.length - 1) / 2) * .25
          const x = facing[0] * Math.cos(turn) + right[0] * Math.sin(turn)
          const z = facing[1] * Math.cos(turn) + right[1] * Math.sin(turn)
          spray(input, x * path, .08 * path, z * path, path, gains, (echo.blur || 0) * Math.sqrt(n), .75)
        })
      }
    }

    // Trunks are small cylinders that scatter mids and highs.
    function addTrees({count, strength}) {
      for (let i = 0; i < count; i++) {
        const tree = [roll() * dims[0], 1.5 * scale, roll() * dims[2]], thick = .5 + roll()
        if (Math.min(between(tree, source), between(tree, listener)) < 2.5 * scale) continue
        inputs.forEach(([p], input) => {
          const there = between(tree, p), back = between(tree, listener), path = there + back
          const gains = perBand(b => strength * thick * scale / (there * back) * Math.min(1, .12 * 2 ** (b * .75)) * airGain(b, path))
          arrivals.push([input, ...tree.map((x, axis) => x - listener[axis]), path, gains])
        })
      }
    }

    // Rows of steps behind you reflect one after another.
    function addSteps({rows, pitch, strength}) {
      for (let i = 0; i < rows; i++) for (const angle of [-.9, 0, .9]) {
        const reach = (6 + i * pitch) * scale
        const x = (right[0] * Math.sin(angle) - facing[0] * Math.cos(angle)) * reach
        const z = (right[1] * Math.sin(angle) - facing[1] * Math.cos(angle)) * reach
        const y = reach * .45, step = [listener[0] + x, listener[1] + y, listener[2] + z]
        inputs.forEach(([p], input) => {
          const path = between(step, p) + between(step, listener)
          const gains = perBand(b => strength * Math.min(1, .15 * 2 ** b) / path / Math.sqrt(3) * airGain(b, path))
          arrivals.push([input, x, y, z, path, gains])
        })
      }
    }

    // ---- lay the arrivals out in time, one array per band, then filter and add the bands
    // Done in overlapping blocks, so that places with a few late echoes cost little.

    const pad = Math.ceil(.012 * rate), start = origin * rate - pad
    const block = powerOfTwo(rate * .25), hop = block / 2, lead = Math.ceil(.02 * rate)
    const weights = bandWeights(block, rate)
    const voiceRe = new Float64Array(block), voiceIm = new Float64Array(block)
    voiceRe.set(minimumPhase(decibels, rate))
    fft(voiceRe, voiceIm)
    const bands = Array.from({length: EARLY}, () => ({re: new Float64Array(block), im: new Float64Array(block), peak: 0}))

    const pairCount = ears ? inputs.length : 1
    const queues = Array.from({length: pairCount}, () => new Map())
    let blocks = 1
    for (const arrival of arrivals) {
      const b = Math.max(0, Math.floor((arrival[4] / speed * rate - start) / hop)), queue = queues[ears ? arrival[0] : 0]
      if (!queue.has(b)) queue.set(b, [])
      queue.get(b).push(arrival)
      blocks = Math.max(blocks, b + 1)
    }
    const size = blocks * hop + block

    function drop(channel, time, gains, shade, behind) {
      const t = time - 3, i = Math.floor(t)
      if (i < 0 || i + TAPS >= block) return
      const shape = sinc[Math.round((t - i) * PHASES)]
      for (let b = 0; b < EARLY; b++) {
        const g = shade ? gains[b] * shade[b] * (1 - BEHIND[b] * behind) : gains[b], band = bands[b]
        const out = channel ? band.im : band.re
        band.peak = Math.max(band.peak, Math.abs(g))
        for (let j = 0; j < TAPS; j++) out[i + j] += g * shape[j]
      }
    }

    const pairs = queues.map(queue => {
      const left = new Float64Array(size), other = new Float64Array(size)
      for (const [b, list] of queue) {
        const base = b * hop - lead, shift = start + base
        for (const band of bands) if (band.peak) { band.re.fill(0); band.im.fill(0); band.peak = 0 }
        for (const [input, x, y, z, path, gains] of list) {
          if (!ears) { drop(input, path / speed * rate - shift, gains); continue }
          const reach = Math.hypot(x, y, z) || 1
          const across = (x * right[0] + z * right[1]) / reach, behind = Math.max(0, -(x * facing[0] + z * facing[1]) / reach)
          for (let ear = 0; ear < 2; ear++) {
            const side = ear ? across : -across
            // Under water the skull is transparent to sound: no shadow.
            const shade = head[spec.speed ? HEAD_STEPS / 2 : Math.round((1 - side) / 2 * HEAD_STEPS)]
            drop(ear, (path - EAR * side) / speed * rate - shift, gains, shade, behind)
          }
        }
        const [re, im] = combine(bands, weights, voiceRe, voiceIm, 1e-5 / nearest)
        for (let i = Math.max(0, -base); i < block; i++) { left[base + i] += re[i]; other[base + i] += im[i] }
      }
      return [left, other]
    })

    if (!enclosed) return {channels: pairs.flat(), rt: null}
    const tails = tail(), most = Math.max(Math.min(size, Math.ceil((mix + .05) * rate - start)), tails[0][0].length)
    const channels = pairs.flatMap((pair, i) => pair.map((early, c) => {
      const out = new Float64Array(most), late = tails[i][c]
      out.set(early.length > most ? early.subarray(0, most) : early)
      for (let n = 0; n < late.length; n++) out[n] += late[n]
      return out
    }))
    return {channels, rt: room.rt}

    // Everything the images leave out: noise built frame by frame from spectra that decay as each band should.
    function tail() {
      // Image sources fill space evenly, which makes 4 pi c / V of energy per second whatever the distance.
      const density = 4 * Math.PI * speed / volume / rate
      const beam = BEAM.map(p => spec.omni ? 1 : (1 - p / 2) ** 2 + (p / 2) ** 2 / 3)
      const longest = Math.max(...room.rt)
      const frame = powerOfTwo(rate * (longest < .4 ? .009 : .018)), hop = frame / 2
      const decay = room.rt.map(t => 3 * Math.LN10 / (t * rate)), common = Math.min(...decay)   // per sample
      const count = Math.ceil(Math.min(MAX_SECONDS + .1, longest * trim / 60 + mix) * rate) + pad
      const bins = () => new Float64Array(hop)
      let direct = 0
      const level = bins(), fall = bins(), rough = bins(), same = bins(), differ = bins()
      for (let k = 1; k < hop; k++) {
        const hz = k * rate / frame, band = bandOf(hz)
        const gain = density * lerpAt(beam, band - 1) * (ears && !spec.speed ? lerpAt(headDiffuse, band - 1) : 1)
        const voiced = 10 ** (decibels(hz) / 20)
        level[k] = Math.sqrt(gain * frame) * voiced
        direct += (voiced / nearest) ** 2 * frame
        fall[k] = lerpAt(decay, band) - common
        rough[k] = scatterAt(band) / freePath * speed / rate
        // In a diffuse field the ears agree at low frequencies and not at high ones.
        const w = 2 * Math.PI * hz * .2 / speed, coherence = ears ? Math.sin(w) / w : 0
        same[k] = Math.sqrt((1 + coherence) / 2); differ[k] = Math.sqrt((1 - coherence) / 2)
      }
      // Once 10 ms of tail hold this much less than the direct sound, the rest would be trimmed anyway.
      const floor = direct / (.01 * rate) * 10 ** (-(trim + 4) / 10)
      const window = Float64Array.from({length: frame}, (_, i) => Math.sin(Math.PI * (i + .5) / frame) / frame)
      const turn = Float64Array.from({length: 1280}, (_, i) => Math.cos(2 * Math.PI * i / 1024))
      const re = new Float64Array(frame), im = new Float64Array(frame)
      let noise = hash(seed + 'tail') | 1
      return Array.from({length: ears ? inputs.length : 1}, () => {
        const left = new Float64Array(count), other = new Float64Array(count)
        let top = hop - 1
        for (let first = Math.floor(pad / hop) * hop - hop; first < count; first += hop) {
          const t = Math.max(0, first + hop + start), emitted = t / rate
          const specular = emitted < mix ? specularAt(emitted) ** 2 : 0
          // A tube keeps its energy from spreading sideways, so it starts out stronger.
          const squeeze = spec.tube ? Math.sqrt(Math.max(1, dims[2] / (2 * Math.max(emitted, origin) * speed))) : 1
          while (top > 8 && level[top] * Math.exp(-fall[top] * t) < level[8] * 1e-5) top--
          re.fill(0); im.fill(0)
          let power = 0
          for (let k = 1; k <= top; k++) {
            let a = level[k] * squeeze * Math.exp(-fall[k] * t)
            if (specular) a *= Math.sqrt(1 - specular * Math.exp(-rough[k] * t))
            power += a * a
            noise ^= noise << 13; noise ^= noise >>> 17; noise ^= noise << 5
            const p = noise & 1023, q = noise >>> 10 & 1023, s = a * same[k], d = a * differ[k]
            const sr = s * turn[p], si = s * turn[p + 256], dr = d * turn[q], di = d * turn[q + 256]
            const lr = sr + dr, li = si + di, rr = sr - dr, ri = si - di
            re[k] = lr - ri; im[k] = li + rr
            re[frame - k] = lr + ri; im[frame - k] = rr - li
          }
          if (emitted > mix && power * Math.exp(-2 * common * t) < floor) break
          fft(re, im)
          for (let i = Math.max(0, -first), end = Math.min(frame, count - first); i < end; i++) {
            left[first + i] += re[i] * window[i]
            other[first + i] += im[i] * window[i]
          }
        }
        // Nothing arrives before the direct sound.
        const step = Math.exp(-common)
        let fade = Math.exp(-common * start)
        for (let i = 0; i < count; i++) {
          const g = fade * clamp((i - pad) / (.0015 * rate), 0, 1)
          left[i] *= g; other[i] *= g
          fade *= step
        }
        return [left, other]
      })
    }
  }

  function combine(bands, {at, part}, voiceRe, voiceIm, floor) {
    const size = voiceRe.length, sumRe = new Float64Array(size), sumIm = new Float64Array(size)
    bands.forEach(({re, im, peak}, b) => {
      if (peak < floor) return
      fft(re, im)
      for (let k = 0; k <= size / 2; k++) {
        const i = at[k], g = i === b ? 1 - part[k] : i === b - 1 ? part[k] : 0
        if (!g) continue
        sumRe[k] += re[k] * g; sumIm[k] += im[k] * g
        if (k && k < size / 2) { sumRe[size - k] += re[size - k] * g; sumIm[size - k] += im[size - k] * g }
      }
    })
    for (let k = 0; k < size; k++) {
      const r = sumRe[k], i = sumIm[k]
      sumRe[k] = (r * voiceRe[k] - i * voiceIm[k]) / size
      sumIm[k] = (r * voiceIm[k] + i * voiceRe[k]) / size
    }
    fft(sumIm, sumRe)
    return [sumRe, sumIm]
  }

  // Both source-side responses convolved with both listener-side ones.
  function chain(before, after) {
    const size = powerOfTwo(before[0].length + after[0].length)
    const [ar, ai, br, bi] = [...before, ...after].map(c => {
      const padded = new Float64Array(size)
      padded.set(c)
      return padded
    })
    fft(ar, ai); fft(br, bi)
    return [0, 1].flatMap(input => {
      const re = new Float64Array(size), im = new Float64Array(size)
      for (let k = 0; k < size; k++) {
        const m = (size - k) % size
        // Pull one real signal's spectrum out of the packed pair, then filter the packed ears with it.
        const xr = input ? (ai[k] + ai[m]) / 2 : (ar[k] + ar[m]) / 2
        const xi = input ? (ar[m] - ar[k]) / 2 : (ai[k] - ai[m]) / 2
        re[k] = (xr * br[k] - xi * bi[k]) / size
        im[k] = (xr * bi[k] + xi * br[k]) / size
      }
      fft(im, re)
      return [re, im]
    })
  }

  // ---------------------------------------------------------------- finishing

  // Samples until the sound stays the given number of dB below its loudest 10 ms.
  function usefulLength(channels, rate, decibels) {
    const block = Math.round(rate * .01), length = channels[0].length, levels = []
    for (let i = 0; i < length; i += block) {
      let sum = 0
      for (const c of channels) for (let n = i, end = Math.min(length, i + block); n < end; n++) sum += c[n] * c[n]
      levels.push(sum)
    }
    const floor = Math.max(...levels) * 10 ** (-decibels / 10)
    let last = levels.length - 1
    while (last > 0 && levels[last] < floor) last--
    return Math.min(length, (last + 1) * block)
  }

  // Power of pink noise through the response relative to pink noise itself: the mean of the plain figure, which is what
  // a limiter sees, and the ITU-R BS.1770 one, which is closer to what you hear. Music sits between mono and unrelated
  // channels, so the two inputs are taken as half correlated.
  function loudness(channels, rate, length) {
    const unit = new Float64Array(length)
    unit[0] = 1
    const reference = weigh(unit, rate, length), weighted = channels.map(c => weigh(c, rate, length))
    return [0, 1].reduce((mean, version) => {
      let sum = 0
      for (const ear of [0, 1]) {
        const a = weighted[ear][version], b = weighted[2 + ear][version]
        for (let i = 0; i < length; i++) sum += a[i] * a[i] + b[i] * b[i] + a[i] * b[i]
      }
      return mean + sum / 4 / reference[version].reduce((total, x) => total + x * x, 0)
    }, 0)
  }
  // The signal made pink, plain and weighted.
  function weigh(signal, rate, length) {
    const plain = new Float64Array(length), out = new Float64Array(length)
    const k = Math.tan(Math.PI * 1682 / rate), vh = 1.585, vb = Math.sqrt(vh), q = k / .7072, a0 = 1 + q + k * k
    const b0 = (vh + vb * q + k * k) / a0, b1 = 2 * (k * k - vh) / a0, b2 = (vh - vb * q + k * k) / a0
    const a1 = 2 * (k * k - 1) / a0, a2 = (1 - q + k * k) / a0
    const pole = Math.exp(-2 * Math.PI * 38 / rate), subsonic = Math.exp(-2 * Math.PI * 20 / rate)
    let p0 = 0, p1 = 0, p2 = 0, s1 = 0, s2 = 0, h0 = 0, h1 = 0, l0 = 0, l1 = 0, d0 = 0, d1 = 0, m0 = 0, m1 = 0
    for (let i = 0; i < length; i++) {
      const x = signal[i]
      p0 = .99765 * p0 + x * .099046; p1 = .963 * p1 + x * .2965164; p2 = .57 * p2 + x * 1.0526913
      const pink = p0 + p1 + p2 + x * .1848, y = b0 * pink + s1
      d0 = subsonic * d0 + pink - m0; m0 = pink
      d1 = subsonic * d1 + d0 - m1; m1 = d0
      plain[i] = d1
      s1 = b1 * pink - a1 * y + s2; s2 = b2 * pink - a2 * y
      h0 = pole * h0 + y - l0; l0 = y
      h1 = pole * h1 + h0 - l1; l1 = h0
      out[i] = h1
    }
    return [plain, out]
  }

  // Trim both ends, set the level and fade the cut.
  function finish(channels, rate, target) {
    const peak = channels.reduce((most, c) => c.reduce((m, x) => Math.max(m, Math.abs(x)), most), 0)
    const first = Math.min(...channels.map(c => c.findIndex(x => Math.abs(x) > peak * .08)).filter(i => i >= 0))
    const lead = Math.round(.0005 * rate)
    const views = channels.map(c => c.subarray(Math.max(0, first - lead)))
    const length = Math.min(usefulLength(views, rate, TRIM_DB), MAX_SECONDS * rate)
    const gain = Math.sqrt(10 ** (target / 10) / loudness(views, rate, usefulLength(views, rate, 35)))
    const fade = Math.min(Math.round(.03 * rate), length >> 2)
    return views.map(view => {
      const c = new Float32Array(length)
      for (let i = 0; i < length; i++) c[i] = view[i] * gain
      for (let i = 0; i < lead; i++) c[i] *= .5 - .5 * Math.cos(Math.PI * i / lead)
      for (let i = 0; i < fade; i++) c[length - 1 - i] *= .5 - .5 * Math.cos(Math.PI * i / fade)
      return c
    })
  }

  // Sound that comes through a partition is heard twice over: once in the room it is played in, as it arrives at the
  // partition, and again in the room you are in, radiated by a few spots on that partition.
  function passThrough(space, at, {size, distance}, options) {
    const {from} = space, {loss, peaks} = PARTITIONS[space.partition]
    // Highs leak through small gaps and fade with distance; lows come off the whole wall and hardly do.
    const leak = i => 5 * Math.log2(at.stretch) * clamp((i - 2) / 3, 0, 1)
    const through = {points: loss.map((db, i) => [62.5 * 2 ** i, loss[0] - db - leak(i)]), peaks}
    const there = layout(from, {size, distance})
    const before = trace(from, {...options, tone: 0, at: there, inputs: speakers(there, from), ears: false, through,
      seed: space.id + 'from', trim: 55})
    const {source, dims} = at, panel = (space.panel || .9) * at.scale
    const horizontal = source[1] < .1 * dims[1] && source[1] < .1 || source[1] > .9 * dims[1]
    const sideways = source[0] < source[2] * .3
    const spots = horizontal ? [[-.8, 0, -.5], [.6, 0, .7], [.1, 0, -.1]]
      : sideways ? [[0, -.3, -.8], [0, .35, .7], [0, 0, 0]] : [[-.45, -.5, 0], [.4, .55, 0], [.05, 0, 0]]
    const input = spots.map(spot => source.map((x, i) => clamp(x + spot[i] * panel, .02, dims[i] - .02)))
    const after = trace(space, {...options, at, inputs: [input], seed: space.id, trim: 60})
    const cut = ({channels}) => channels.map(c => c.subarray(0, usefulLength(channels, options.rate, 60)))
    const rt = before.rt.map((t, i) => Math.max(t, after.rt ? after.rt[i] : 0))
    return {channels: chain(cut(before), cut(after)), rt}
  }

  function render(space, {size = 100, distance = 100, tone = 0} = {}, rate = 48000) {
    if (space.bypass) return null
    const at = layout(space, {size, distance}), options = {rate, tone: clamp(tone, -100, 100)}
    let traced
    if (space.kind === 'beyond') traced = passThrough(space, at, {size, distance}, options)
    else {
      const mono = space.mono ?? space.kind === 'device'
      traced = trace(space, {...options, at, inputs: mono ? [[at.source]] : speakers(at, space), seed: space.id})
      // A single speaker gets both inputs. Separate copies, so that the result can be transferred between threads.
      if (mono) traced.channels.push(...traced.channels)
    }
    const channels = finish(traced.channels, rate, space.kind === 'beyond' ? -1.2 : 0), {rt} = traced
    return {channels, seconds: channels[0].length / rate, rt60: rt ? (rt[3] + rt[4]) / 2 : 0, bands: rt}
  }

  return {
    groups,
    byId: id => index.get(id),
    defaults: {amount: 100, size: 100, distance: 100, tone: 0},
    render,
    layout
  }
})()

if (typeof module !== 'undefined' && module.exports) module.exports = Spaces
