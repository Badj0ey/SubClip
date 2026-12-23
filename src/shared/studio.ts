export interface Caption {
  text: string
  start: number
  end: number
  x: number
  y: number
  font: string
  size: number
  color: string
  outline: number
  track: number
}

export interface Shot {
  id: string
  name: string
  start: number
  end: number
  duration: number
  captions: Caption[]
}

export interface Movie {
  shots: Shot[]
  burn: boolean
  height: number
}

export function timeline(shots: Shot[]): Caption[] {
  let offset = 0
  const result: Caption[] = []
  for (const s of shots) {
    if (!(s.start >= 0 && s.end > s.start && s.end <= s.duration && Number.isFinite(s.duration))) {
      throw new Error('请检查片段的入点与出点')
    }
    for (const c of s.captions) {
      const start = Math.max(s.start, c.start)
      const end = Math.min(s.end, c.end)
      if (end > start && c.text.trim()) {
        result.push({ ...c, start: offset + (start - s.start), end: offset + (end - s.start) })
      }
    }
    offset += s.end - s.start
  }
  return result.sort((a, b) => a.start - b.start || a.track - b.track)
}

export interface Submission {
  title:string
  tags:string
  desc:string
  tid:number
  original:boolean
  source:string
}
