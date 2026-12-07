export const MAP_W = 504
export const MAP_H = 320

export const areas = [
  { id: 'reception', name: 'Reception', x: 10, y: 11, w: 108, h: 81, color: '#655275', tint: '#b6a1d1' },
  { id: 'meeting', name: 'Meeting Room', x: 124, y: 11, w: 215, h: 81, color: '#675064', tint: '#e7a8c5' },
  { id: 'library', name: 'Library', x: 345, y: 11, w: 149, h: 81, color: '#635651', tint: '#eac392' },
  { id: 'command', name: 'Command Center', x: 10, y: 98, w: 108, h: 114, color: '#494666', tint: '#9da7ed' },
  { id: 'development', name: 'Development', x: 124, y: 98, w: 215, h: 114, color: '#48626a', tint: '#91d2c6' },
  { id: 'qa', name: 'QA Lab', x: 345, y: 98, w: 149, h: 114, color: '#57536a', tint: '#b8aee7' },
  { id: 'human', name: 'Human Desk', x: 10, y: 218, w: 108, h: 91, color: '#64544f', tint: '#f3c987' },
  { id: 'lounge', name: 'Lounge', x: 124, y: 218, w: 370, h: 91, color: '#5e4c64', tint: '#e6a7c4' },
] as const

export type AreaId = typeof areas[number]['id']

type Paint = (x: number, y: number, width: number, height: number, color: string) => void

function table(paint: Paint, x: number, y: number, width: number, depth: number, top = '#ca906a') {
  paint(x + 2, y + 4, width + 2, depth + 7, '#28233466')
  paint(x + 2, y + 2, 3, depth + 8, '#603c44')
  paint(x + width - 5, y + 2, 3, depth + 8, '#603c44')
  paint(x, y, width, depth + 3, '#643e4b')
  paint(x, y, width, depth, top)
  paint(x + 2, y + 1, width - 4, 1, '#f5bf8a')
  paint(x + 2, y + depth - 2, width - 4, 1, '#845359')
}

function chair(paint: Paint, x: number, y: number, color = '#bb7381') {
  paint(x + 1, y + 3, 11, 11, '#2b2537aa')
  paint(x + 2, y + 1, 7, 11, '#503f5a')
  paint(x + 1, y, 9, 7, color)
  paint(x + 2, y + 1, 7, 1, '#f5b7aa')
  paint(x + 4, y + 10, 3, 3, '#48384c')
  paint(x + 2, y + 13, 7, 1, '#48384c')
}

function plant(paint: Paint, x: number, y: number) {
  paint(x - 2, y + 12, 17, 6, '#26223377')
  paint(x + 3, y + 10, 9, 7, '#9f5c68')
  paint(x + 2, y + 9, 11, 3, '#d18c87')
  paint(x + 7, y + 1, 2, 9, '#6d9c76')
  paint(x + 1, y + 4, 6, 4, '#6fa68b')
  paint(x + 8, y + 2, 6, 4, '#83b19a')
  paint(x + 5, y - 1, 4, 4, '#92bd95')
  paint(x, y + 3, 3, 3, '#9bbd95')
}

function monitor(paint: Paint, x: number, y: number, screen = '#68b7b3') {
  paint(x, y, 17, 11, '#392d43')
  paint(x + 2, y + 2, 13, 7, '#463d59')
  paint(x + 3, y + 3, 10, 1, screen)
  paint(x + 3, y + 5, 6, 1, screen)
  paint(x + 3, y + 7, 8, 1, '#b6acdb')
  paint(x + 7, y + 11, 3, 2, '#6d617f')
  paint(x + 4, y + 13, 9, 1, '#40374d')
}

function workstation(paint: Paint, x: number, y: number, screen: string) {
  table(paint, x, y + 7, 35, 13, '#b09482')
  monitor(paint, x + 5, y, screen)
  paint(x + 4, y + 15, 14, 2, '#e2b6a2')
  paint(x + 24, y + 13, 4, 4, '#e8ba8d')
  paint(x + 28, y + 14, 2, 2, '#e8ba8d')
  chair(paint, x + 13, y + 24, '#8b95ad')
}

function bookcase(paint: Paint, x: number, y: number, width: number) {
  paint(x + 2, y + 3, width, 26, '#2a233477')
  paint(x, y, width, 25, '#936768')
  paint(x + 2, y + 2, width - 4, 8, '#46364b')
  paint(x + 2, y + 13, width - 4, 8, '#46364b')
  paint(x, y, width, 2, '#c59378')
  paint(x, y + 10, width, 2, '#b17c72')
  const bookColors = ['#d78f80', '#89a88e', '#bb9cca', '#cfa675']
  for (let n = 3; n < width - 4; n += 4) {
    paint(x + n, y + 4 - n % 3, 3, 6 + n % 3, bookColors[(n + Math.floor(n / 4)) % 4])
    paint(x + n, y + 15 - n % 2, 3, 6 + n % 2, bookColors[(n + Math.floor(n / 4) + 2) % 4])
  }
}

function rug(paint: Paint, x: number, y: number, width: number, height: number, color: string, trim: string) {
  paint(x, y + 2, width + 2, height, '#29243666')
  paint(x, y, width, height, color)
  paint(x + 3, y + 2, width - 6, 1, trim)
  paint(x + 3, y + height - 3, width - 6, 1, trim)
  paint(x + 2, y + 3, 1, height - 6, trim)
  paint(x + width - 3, y + 3, 1, height - 6, trim)
  for (let i = 5; i < width - 4; i += 5) {
    paint(x + i, y - 1, 2, 1, trim)
    paint(x + i, y + height, 2, 1, trim)
  }
}

function serverRack(paint: Paint, x: number, y: number, cool = false) {
  paint(x + 3, y + 4, 20, 30, '#2b253777')
  paint(x, y, 21, 31, '#3c344e')
  paint(x + 1, y + 1, 18, 3, '#81738a')
  paint(x + 19, y + 2, 2, 28, '#60536f')
  for (let i = 0; i < 4; i++) {
    paint(x + 3, y + 6 + i * 6, 14, 4, '#292638')
    paint(x + 4, y + 7 + i * 6, 6, 1, '#5c536a')
    paint(x + 13, y + 7 + i * 6, 1, 1, cool ? '#a2d7c1' : '#e4aa88')
    paint(x + 15, y + 7 + i * 6, 1, 1, '#c0a7d8')
  }
}

function couch(paint: Paint, x: number, y: number, color: string) {
  paint(x + 2, y + 5, 54, 19, '#2b253777')
  paint(x + 1, y + 1, 52, 18, '#6c435f')
  paint(x + 3, y, 48, 11, color)
  paint(x + 4, y + 2, 46, 2, '#f1aea5')
  paint(x + 6, y + 9, 20, 7, color)
  paint(x + 28, y + 9, 20, 7, color)
  paint(x, y + 7, 5, 13, '#a36e87')
  paint(x + 49, y + 7, 5, 13, '#a36e87')
  paint(x + 5, y + 20, 3, 2, '#493744')
  paint(x + 46, y + 20, 3, 2, '#493744')
}

export function drawOffice(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  ctx.imageSmoothingEnabled = false

  const paint: Paint = (x, y, width, height, color) => {
    ctx.fillStyle = color
    ctx.fillRect(x, y, width, height)
  }

  paint(0, 0, MAP_W, MAP_H, '#322c42')
  for (let y = 0; y < MAP_H; y += 8) {
    for (let x = 0; x < MAP_W; x += 8) {
      paint(x + 1, y + 1, 7, 7, ((x + y) / 8) % 2 ? '#3e364d' : '#3a3349')
    }
  }

  for (const zone of areas) {
    const { x, y, w, h, color } = zone
    paint(x - 2, y - 2, w + 4, h + 4, '#241f32')
    paint(x, y, w, h, color)
    for (let row = 0; row < h - 9; row += 8) {
      for (let col = 0; col < w; col += 8) {
        const style = (row * 19 + col * 31 + x) % 17
        paint(x + col, y + 9 + row, Math.min(8, w - col), Math.min(8, h - row - 9), style < 5 ? '#fff4fa09' : style > 12 ? '#221b350a' : '#fff8ed02')
        paint(x + col, y + 9 + row, Math.min(8, w - col), 1, '#2a233222')
        paint(x + col, y + 9 + row, 1, Math.min(8, h - row - 9), '#2a233222')
      }
    }
    paint(x, y, w, 7, '#494057')
    paint(x, y, w, 2, '#827185')
    paint(x, y + 7, w, 3, '#2c263c55')
    paint(x, y, 2, h, '#27223577')
    paint(x + w - 2, y, 2, h, '#27223555')
    paint(x + 2, y + h - 2, w - 4, 2, '#31283d88')
    for (const distance of [11, w - 20]) {
      paint(x + distance, y + 3, 8, 3, '#b7a6bb')
      paint(x + distance + 2, y + 3, 4, 1, '#e5cad9')
    }
  }

  // Reception
  rug(paint, 44, 47, 42, 20, '#735e84', '#9a7f9b')
  chair(paint, 54, 35, '#b683a0')
  table(paint, 39, 44, 43, 12, '#c18e7c')
  monitor(paint, 48, 38, '#d4a5d2')
  paint(71, 46, 7, 4, '#ead2a1')
  plant(paint, 19, 28)
  bookcase(paint, 94, 23, 16)

  // Meeting Room
  rug(paint, 164, 35, 135, 42, '#71576d', '#97788c')
  for (let i = 0; i < 4; i++) {
    chair(paint, 183 + i * 26, 31)
    chair(paint, 183 + i * 26, 61)
  }
  table(paint, 176, 42, 112, 20)
  paint(186, 47, 13, 7, '#e4d2bb')
  paint(188, 49, 9, 1, '#ad8b8d')
  paint(188, 51, 6, 1, '#ad8b8d')
  paint(223, 47, 13, 7, '#b48486')
  paint(226, 49, 7, 3, '#eacdb4')
  plant(paint, 141, 27)
  plant(paint, 312, 63)

  // Library
  bookcase(paint, 359, 23, 50)
  bookcase(paint, 413, 23, 38)
  bookcase(paint, 456, 23, 25)
  rug(paint, 368, 54, 57, 20, '#7c615d', '#a68977')
  table(paint, 381, 57, 29, 8, '#ae8472')
  paint(389, 58, 12, 4, '#efd1ad')
  plant(paint, 468, 61)

  // Command center
  paint(29, 117, 67, 28, '#3b324a')
  paint(31, 119, 63, 22, '#373550')
  paint(36, 122, 21, 2, '#c3b3dd')
  for (let i = 0; i < 9; i++) {
    paint(38 + i * 5, 138 - (i * 3 + i % 3) % 13, 3, 1 + (i * 3 + i % 3) % 13, i % 2 === 0 ? '#92b5cf' : '#b5a0d6')
  }
  table(paint, 30, 156, 66, 15, '#a78b9d')
  monitor(paint, 38, 148, '#a5b8ed')
  monitor(paint, 66, 148, '#83b9b6')
  chair(paint, 44, 176, '#a99bc4')
  chair(paint, 68, 176, '#a99bc4')
  plant(paint, 98, 187)

  // Development
  rug(paint, 137, 115, 189, 69, '#4a676f', '#76949a')
  const screenColors = ['#90c9b0', '#c0afdb', '#82b8cf', '#ebb487']
  for (let i = 0; i < 4; i++) workstation(paint, 146 + i * 46, 132 + (i % 2) * 10, screenColors[i])
  paint(160, 190, 142, 1, '#91c4bd68')
  paint(161, 192, 140, 1, '#2d4d5a83')
  plant(paint, 313, 181)

  // QA lab
  serverRack(paint, 358, 117, true)
  serverRack(paint, 382, 117)
  serverRack(paint, 406, 117, true)
  workstation(paint, 443, 136, '#b4a9dd')
  paint(362, 159, 63, 2, '#9092ac66')
  paint(362, 164, 52, 1, '#9092ac66')
  table(paint, 372, 177, 29, 11, '#9c8ba2')
  paint(380, 179, 12, 2, '#d7c5b1')

  // Human desk
  rug(paint, 25, 244, 72, 43, '#735b58', '#a28770')
  workstation(paint, 38, 243, '#edc088')
  paint(77, 253, 11, 14, '#815563')
  paint(79, 255, 7, 2, '#e2bc92')
  plant(paint, 100, 228)

  // Lounge
  rug(paint, 149, 239, 164, 48, '#765f77', '#9b7f9b')
  couch(paint, 161, 242, '#b47892')
  couch(paint, 240, 242, '#b17d9c')
  table(paint, 210, 268, 31, 10, '#b8867d')
  paint(217, 270, 6, 4, '#d8b495')
  paint(226, 271, 4, 3, '#c1abbf')
  plant(paint, 134, 228)
  plant(paint, 306, 237)
  bookcase(paint, 347, 233, 48)
  table(paint, 419, 246, 53, 18, '#ad888d')
  paint(444, 239, 14, 12, '#504064')
  paint(446, 241, 10, 7, '#b8a3c5')
  paint(425, 247, 7, 5, '#e1b79e')
  chair(paint, 438, 272, '#b37d93')
  plant(paint, 474, 280)

  // Doorways connect each room to the hallway.
  for (const zone of areas) {
    const door = zone.x + Math.round(zone.w * 0.7)
    paint(door, zone.y + zone.h - 2, 16, 4, '#9a7484')
    paint(door + 1, zone.y + zone.h - 2, 14, 1, '#d4a7a9')
    paint(door + 3, zone.y + zone.h, 10, 2, '#80687d')
  }
}

const avatar = [
  '....hhhhh...',
  '...hhhhhhh..',
  '...hsssshh..',
  '...sessesh..',
  '...ssssssh..',
  '....ssss....',
  '....cccc....',
  '...cccccc...',
  '..sccccccs..',
  '..sccccccs..',
  '...tttttt...',
  '...tt..tt...',
  '..ttt..ttt..',
]

const palettes = [
  ['#563d50', '#f1bc97', '#a98fcd', '#574763'],
  ['#3c3e5a', '#bd896e', '#80bdb4', '#4d4666'],
  ['#603f54', '#f0c3ac', '#d48791', '#594262'],
  ['#4d3650', '#ab7768', '#dba776', '#51455b'],
  ['#70506a', '#ecc3a3', '#9ea3d4', '#473c53'],
]

export function drawAvatar(canvas: HTMLCanvasElement, index: number) {
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  const [hair, skin, coat, trousers] = palettes[index % palettes.length]
  const colors: Record<string, string> = { h: hair, s: skin, e: '#3a2c48', c: coat, t: trousers }
  ctx.clearRect(0, 0, 16, 16)
  ctx.fillStyle = '#251b4266'
  ctx.fillRect(1, 14, 14, 2)
  avatar.forEach((row, y) => Array.from(row).forEach((pixel, x) => {
    const color = colors[pixel]
    if (color) {
      ctx.fillStyle = color
      ctx.fillRect(x + 2, y + 1, 1, 1)
    }
  }))
}
