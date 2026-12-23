import {createRequire} from 'node:module'
const require = createRequire(import.meta.url)
// Real FFmpeg integration with isolated settings and simulated native dialogs.
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const assert = require('node:assert/strict')
const {execFileSync} = require('node:child_process')
const dir = fs.mkdtempSync(path.join(os.tmpdir(),'subclip-studio-'))
const ffmpeg = process.env.FFMPEG || path.resolve('vendor/ffmpeg/ffmpeg.exe')
async function test(){
  const handlers = {}
  const native = path.join(dir,'node_modules','electron','index.js')
  fs.mkdirSync(path.dirname(native),{recursive:true})
  fs.writeFileSync(native, 'module.exports={app:{getPath:()=>require("path").resolve(__dirname,"../..")},protocol:{handle(){}},dialog:{},ipcMain:{},safeStorage:{isEncryptionAvailable:()=>false}}')
  const mock = require(native)
  mock.ipcMain.handle = (key,cb)=>handlers[key]=cb
  fs.writeFileSync(path.join(dir,'settings.json'),JSON.stringify({ffmpegPath:ffmpeg}))
  const out=path.join(dir,'studio.cjs')
  require('esbuild').buildSync({entryPoints:['src/main/studio.ts'],external:['electron'],alias:{'@shared':'./src/shared'},bundle:true,platform:'node',outfile:out})
  await require(out).registerStudio()
  mock.dialog.showMessageBox=async()=>{throw Error('unexpected confirmation')}
  await assert.rejects(()=>handlers['publish:send'](null,{}),/biliup/)
  const movie={shots:[],burn:true,height:720}
  for(const audio of [false,true]){
    const file=path.join(dir,'source-'+audio+'.mp4')
    const args=['-v','error','-f','lavfi','-i','color=blue:s=640x360:r=30:d=2']
    if(audio) args.push('-f','lavfi','-i','sine=d=2')
    execFileSync(ffmpeg,[...args,'-c:v','libx264',file])
    mock.dialog.showOpenDialog=async()=>({filePaths:[file]})
    const clip=await handlers['studio:pick']()
    const frame=await handlers['studio:frame'](null,clip.id,0.5,1)
    assert.ok(Math.abs(frame-16/30)<0.001)
    const wave=await handlers['studio:wave'](null,clip.id)
    assert.equal(wave.startsWith('data:image/png'),audio)
    movie.shots.push({...clip,start:0.5,end:1.5,duration:2,captions:audio?[{
      start:0.7,end:1.8,text:'字幕 Test',font:'Arial',size:80,color:'#ffffff',x:960,y:540,outline:3,track:1
    }]:[]})
  }
  const project=path.join(dir,'demo.subclip')
  mock.dialog.showSaveDialog=async()=>({filePath:project})
  mock.dialog.showOpenDialog=async()=>({filePaths:[project]})
  assert.ok(await handlers['studio:projectSave'](null,movie,'[]'))
  assert.deepEqual((await handlers['studio:projectOpen']()).movie,movie)
  for(const type of ['srt','ass','mp4']){
    const file=path.join(dir,'output.'+type)
    mock.dialog.showSaveDialog=async()=>({filePath:file})
    console.log(await handlers['studio:export'](null,movie,type))
    if(type==='srt')assert.match(fs.readFileSync(file,'utf8'),/00:00:01,200 --> 00:00:02,000/)
    if(type==='ass')assert.ok(fs.readFileSync(file,'utf8').includes('\\pos(960,540)'))
    if(type==='mp4'){
      const frames=execFileSync(ffmpeg,['-v','error','-i',file,'-map','0:v:0','-f','framemd5','-'],{encoding:'utf8'}).split('\n').filter(l=>l.startsWith('0,'))
      assert.equal(frames.length,60)
      assert.notEqual(frames[5].split(',').pop(),frames[48].split(',').pop())
      execFileSync(ffmpeg,['-v','error','-i',file,'-map','0:a:0','-f','null','-'])
    }
  }
}
test().finally(()=>fs.rmSync(dir,{recursive:true,force:true}))
