import { registerPublish } from './publish'
import { app, dialog, ipcMain, net, protocol } from 'electron'
import { basename, extname, join, dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { mkdtemp, readFile, rm, writeFile, rename } from 'node:fs/promises'
import { type Movie, type Caption, timeline } from '@shared/studio'
import { buildAss, escapeAssText, formatAssTime } from './slice/ass'
import { encodeVideo, resolveFfmpeg, runFfmpeg, concatVideos } from './slice/ffmpeg'
import { toSrt, parseSrt, decodeBuffer } from './srt'

const media = new Map<string, string>()
const source = (id: string): string => {
  const path = media.get(id)
  if (!path) throw new Error('素材不可用，请重新导入')
  return path
}

function ass(captions: Caption[]): string {
  const head = buildAss([], {width:1920,height:1080,fontName:'Microsoft YaHei',fontSize:60})
  return head + captions.map(c => {
    const font = c.font.replace(/[,{}\\\r\n]/g, '').slice(0, 100)
    const color = /^#[0-9a-f]{6}$/i.test(c.color) ? c.color.slice(5)+c.color.slice(3,5)+c.color.slice(1,3) : 'FFFFFF'
    const tags = '{\\an5\\pos('+Math.round(c.x)+','+Math.round(c.y)+')\\fn'+font+'\\fs'+Math.round(c.size)+'\\bord'+Math.round(c.outline)+'\\c&H'+color+'&}'
    return ['Dialogue: '+Math.round(c.track),formatAssTime(c.start),formatAssTime(c.end),'Default','','0','0','0','',tags+escapeAssText(c.text)].join(',')
  }).join('\n') + '\n'
}

let running: AbortController | undefined
export function cancelStudio():void { running?.abort() }

async function render(movie: Movie, file: string, signal: AbortSignal): Promise<string> {
  const exe = resolveFfmpeg()
  if (!exe) throw new Error('请先配置 FFmpeg')
  const dir = await mkdtemp(join(dirname(file), '.subclip-'))
  let cpu = false
  const outputs: string[] = []
  try {
    const h = movie.height === 720 ? 720 : 1080
    const w = h * 16 / 9
    for (const [i, shot] of movie.shots.entries()) {
      signal.throwIfAborted()
      const input = source(shot.id)
      const target = join(dir, i+'.mp4')
      const duration = (shot.end - shot.start).toFixed(6)
      let hasAudio = false
      await runFfmpeg(exe, ['-hide_banner','-i',input,'-t','0.02','-f','null','-'], {
        signal, onLog: s => { if (/Audio:/.test(s)) hasAudio = true }
      })
      const vf = ['scale='+w+':'+h+':force_original_aspect_ratio=decrease','pad='+w+':'+h+':(ow-iw)/2:(oh-ih)/2','setsar=1','fps=30']
      const lines = timeline([shot])
      if (movie.burn && lines.length) {
        await writeFile(join(dir,'track.ass'), ass(lines))
        vf.push('ass=track.ass')
      }
      const args = ['-ss',String(shot.start),'-i',input]
      if (!hasAudio) args.push('-f','lavfi','-i','anullsrc=cl=stereo:r=48000')
      args.push('-map','0:v:0','-map',hasAudio?'0:a:0':'1:a:0','-t',duration,
        '-vf',vf.join(','),'-af','apad','-c:a','aac','-ar','48000','-ac','2',
        '-c:v','libx264','-preset','veryfast','-crf','20','-pix_fmt','yuv420p','-y',target)
      await encodeVideo(exe, args, {cwd:dir, signal}, () => { cpu = true })
      outputs.push(target)
    }
    const merged = join(dir,'movie.mp4')
    if (outputs.length > 1) await concatVideos(exe, outputs, merged, { signal })
    signal.throwIfAborted()
    await rename(outputs.length > 1 ? merged : outputs[0], file)
    return cpu ? '已使用 CPU 回退编码完成导出' : '视频导出完成'
  } finally {
    await rm(dir, {recursive:true, force:true}).catch(() => undefined)
  }
}

export async function registerStudio(): Promise<void> {
  let lastMovie: string | undefined
  registerPublish(() => lastMovie)
  const catalog = join(app.getPath('userData'), 'studio-media.json')
  try {
    for (const [key,path] of JSON.parse(await readFile(catalog,'utf8'))) media.set(key,path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  protocol.handle('subclip-media', async request => {
    const id = new URL(request.url).pathname.slice(1)
    if (!media.has(id)) return new Response(null,{ status:404 })
    const headers = new Headers()
    const range = request.headers.get('range')
    if (range) headers.set('range',range)
    const response = await net.fetch(pathToFileURL(source(id)).href, { headers })
    const output = new Headers(response.headers)
    output.set('Access-Control-Allow-Origin','*')
    return new Response(response.body,{ status:response.status, headers:output })
  })
  ipcMain.handle('studio:projectSave',async(_,movie:Movie,cover:string|null)=>{
    timeline(movie.shots)
    const {filePath}=await dialog.showSaveDialog({defaultPath:'工程.subclip',filters:[{name:'字幕剪工程',extensions:['subclip']}]})
    if(!filePath)return false
    if(extname(filePath).toLowerCase()!=='.subclip')throw new Error('请保留 .subclip 扩展名')
    const temp=filePath+'.'+randomUUID()+'.tmp'
    try{
      await writeFile(temp,JSON.stringify({version:1,movie,cover}))
      await rename(temp,filePath)
      return true
    }finally{await rm(temp,{force:true}).catch(()=>undefined)}
  })
  ipcMain.handle('studio:projectOpen',async()=>{
    const path=(await dialog.showOpenDialog({properties:['openFile'],filters:[{name:'字幕剪工程',extensions:['subclip']}]})).filePaths[0]
    if(!path)return null
    if(extname(path).toLowerCase()!=='.subclip')throw new Error('请选择 .subclip 工程')
    const data=JSON.parse(await readFile(path,'utf8'))
    const movie:Movie=data.movie
    if(data.version!==1||!Array.isArray(movie?.shots))throw new Error('无法识别的工程格式')
    timeline(movie.shots)
    for(const shot of movie.shots){
      if(!media.has(shot.id))throw new Error('当前素材库没有该视频，请在原电脑打开')
      if(typeof shot.name!=='string'||!Array.isArray(shot.captions))throw new Error('工程数据有误')
    }
    if(data.cover){
      const layers=JSON.parse(data.cover)
      if(!Array.isArray(layers)||layers.some(l=>typeof l.src!=='string'||(l.src&&!/^data:image\/(png|jpeg);base64,/.test(l.src))))throw new Error('工程封面格式有误')
    }
    return {name:basename(path,extname(path)),movie,cover:data.cover||null}
  })
  ipcMain.handle('studio:subtitles', async () => {
    const result = await dialog.showOpenDialog({properties:['openFile'],filters:[{name:'字幕',extensions:['srt','vtt']}]})
    const path = result.filePaths[0]
    if(!path)return []
    if(!/\.(srt|vtt)$/i.test(path))throw new Error('请选择 SRT 或 VTT')
    return parseSrt(decodeBuffer(await readFile(path)).text).cues
  })
  ipcMain.handle('studio:pick', async () => {
    const extensions = ['mp4','mov','m4v','webm']
    const result = await dialog.showOpenDialog({properties:['openFile'],filters:[{name:'视频',extensions}]})
    const path = result.filePaths[0]
    if (!path) return null
    if (!extensions.includes(extname(path).slice(1).toLowerCase())) throw new Error('请选择支持的视频')
    const id = randomUUID()
    media.set(id,path)
    const tmp = catalog+'.'+id+'.tmp'
    await writeFile(tmp,JSON.stringify([...media]))
    await rename(tmp,catalog)
    return { id, name:basename(path) }
  })
  const waves = new Map<string, Promise<string>>()
  ipcMain.handle('studio:wave', (_, id:string) => {
    const path=source(id)
    const exe=resolveFfmpeg()
    if (!exe) return ''
    if (!waves.has(id)) {
      if (waves.size >= 24) waves.delete(waves.keys().next().value!)
      waves.set(id, (async () => {
        const dir=await mkdtemp(join(app.getPath('temp'),'wave-'))
        const out=join(dir,'audio.png')
        try {
          await runFfmpeg(exe,['-v','error','-i',path,'-filter_complex',
            '[0:a:0]aformat=channel_layouts=mono,aresample=2000,showwavespic=s=1200x80:colors=0x59ddc8:scale=sqrt',
            '-frames:v','1',out])
          return 'data:image/png;base64,'+(await readFile(out)).toString('base64')
        } catch {return ''} finally {await rm(dir,{recursive:true,force:true})}
      })())
    }
    return waves.get(id)
  })
  ipcMain.handle('studio:frame', async (_, id:string, at:number, direction:number) => {
    const exe=resolveFfmpeg()
    if (!exe || !Number.isFinite(at) || at<0) throw new Error('请检查 FFmpeg 或播放位置')
    const start=Math.max(0,at-1)
    let log=''
    await runFfmpeg(exe,['-hide_banner','-ss',String(start),'-i',source(id),'-t','2.2',
      '-an','-vf','showinfo','-f','null','-'],{onLog:chunk=>{log+=chunk}})
    const frames=[...log.matchAll(/pts_time:\s*([0-9.e+-]+)/g)].map(m=>Number(m[1])+start)
    const current=frames.filter(t=>t<=at+0.0001).length-1
    return frames[current+(direction>0?1:-1)] ?? at
  })
  ipcMain.handle('studio:cancel', () => running?.abort())
  ipcMain.handle('studio:export', async (_, movie: Movie, type: string) => {
    if (!['mp4','srt','ass'].includes(type) || !movie.shots.length) throw new Error('请添加片段')
    const cues = timeline(movie.shots)
    if (!cues.length && type !== 'mp4') throw new Error('所选区间没有字幕')
    const {filePath} = await dialog.showSaveDialog({defaultPath:'SubClip.'+type,filters:[{name:type,extensions:[type]}]})
    if (!filePath) return ''
    if (extname(filePath).toLowerCase() !== '.'+type) throw new Error('请保留文件扩展名')
    if ([...media.values()].some(p => p.toLowerCase() === filePath.toLowerCase())) throw new Error('请勿覆盖原始素材')
    if (type !== 'mp4') {
      await writeFile(filePath, type === 'ass' ? ass(cues) : toSrt(cues.map((c,i)=>({...c,index:i+1}))))
      return '字幕导出完成'
    }
    if (running) throw new Error('已有成片正在导出')
    running = new AbortController()
    try {
      const result = await render(movie,filePath,running.signal)
      lastMovie=filePath
      return result
    } finally {
      running = undefined
    }
  })
}
