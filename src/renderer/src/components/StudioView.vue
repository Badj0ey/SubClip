<script setup lang="ts">
import { computed, ref, watch, onBeforeUnmount, onMounted } from 'vue'
import { type Shot, type Caption, type Movie, timeline } from '@shared/studio'
import { useUiStore } from '../stores/ui'
import CoverDesk from './CoverDesk.vue'

const ui = useUiStore()
const message = (e:unknown) => ui.showToast(String(e), 'error')
const copy = <T,>(v:T):T => JSON.parse(JSON.stringify(v))
function read<T>(key:string, fallback:T):T {
  try { return JSON.parse(localStorage.getItem('studio.'+key) || 'null') ?? fallback } catch { return fallback }
}
const blank = ():Movie => ({shots:[],burn:true,height:1080})
const name = ref(read('current','我的工程'))
const projects = ref(read<string[]>('projects',[]))
const draft = (n:string) => read<Movie>('draft.'+n,read('project.'+n, blank()))
const movie = ref(draft(name.value))
const favorites = ref(read<Shot[]>('favorites',[]))
const video = ref<HTMLVideoElement>()
const pos = ref(0)
const ci = ref(-1)
const shot = computed(()=>movie.value.shots[pos.value])
const cue = computed(()=>shot.value?.captions[ci.value])
const time = ref(0)
const busy = ref(false)
const cover = ref(false)
function switchDesk(to:'edit'|'cover'|'post'){
  video.value?.pause()
  posting.value=to==='post'
  cover.value=to==='cover'
}
const posting = ref(false)
const publishedFile = ref('')
const client = ref('')
const postStatus=ref('')
const bound=ref<Record<string,string>>({})
const post=ref(read('uploadTemplate',{title:'',tags:'',desc:'',tid:0,source:'',original:false}))
function savePost(){localStorage.setItem('studio.uploadTemplate',JSON.stringify(post.value));ui.showToast('已保存投稿模板','success')}
async function connect(){
  try{client.value=await window.api.publishConnect()||client.value}catch{message('请检查 biliup 客户端、账号文件和网络连接')}
}
async function submit(){
  if(publishedFile.value!==name.value+JSON.stringify(movie.value))return message('请先导出当前工程的最新 MP4')
  busy.value=true
  postStatus.value='正在检查账号，确认后将开始投稿…'
  try {postStatus.value=await window.api.publishSend(copy(post.value),bound.value[name.value])||'已取消'}
  catch(e){postStatus.value=String(e)}finally{busy.value=false}
}
const official=()=>window.api.publishOfficial()
const saved = ref('自动保存')
const undo:string[] = [], redo:string[] = []
let last = JSON.stringify(movie.value)
let pauseHistory = false
let timer:ReturnType<typeof setTimeout>
const url = (s:Shot) => 'subclip-media://local/'+s.id
const duration = computed(()=>movie.value.shots.reduce((a,s)=>a+s.end-s.start,0))
const active = computed(()=>shot.value?.captions.filter(c=>time.value>=c.start && time.value<c.end) || [])
function persist(manual=false){
  clearTimeout(timer)
  try {
    if(!projects.value.includes(name.value)) projects.value.unshift(name.value)
    const save = (k:string,v:unknown)=>localStorage.setItem('studio.'+k,JSON.stringify(v))
    save('current',name.value)
    save('projects',projects.value)
    save('draft.'+name.value,movie.value)
    save('favorites',favorites.value)
    if(manual) save('project.'+name.value,movie.value)
    saved.value = manual?'工程已保存':'草稿已保存'
  } catch {saved.value='保存失败 · 本地存储空间不足'}
}
function checkpoint(){
  const next=JSON.stringify(movie.value)
  if(last===next)return
  undo.push(last)
  if(undo.length>60)undo.shift()
  redo.length=0
  last=next
}
watch(movie,()=>{
  if(pauseHistory)return
  saved.value='正在编辑'
  clearTimeout(timer)
  timer=setTimeout(()=>{checkpoint();persist()},500)
},{deep:true,flush:'sync'})
function restore(back:boolean){
  checkpoint()
  const snap=(back?undo:redo).pop()
  if(!snap)return
  ;(back?redo:undo).push(last)
  last=snap
  pauseHistory=true
  movie.value=JSON.parse(snap)
  pauseHistory=false
  select(Math.min(pos.value,movie.value.shots.length-1))
  persist()
}
const newName=ref('')
function open(n:string, mode='open'){
  n=n.trim()
  if(!n)return
  if(mode!=='open' && projects.value.includes(n))return message('工程名已存在')
  persist()
  pauseHistory=true
  if(mode==='copy'){
    const art=localStorage.getItem('cover.'+name.value)
    if(art)localStorage.setItem('cover.'+n,art)
  }
  name.value=n
  movie.value=mode==='new'?blank():mode==='copy'?copy(movie.value):draft(n)
  undo.length=redo.length=0
  last=JSON.stringify(movie.value)
  pauseHistory=false
  newName.value=''
  select(0)
  persist()
}
async function saveProject(){
  try{
    if(await window.api.studioProjectSave(copy(movie.value),localStorage.getItem('cover.'+name.value))){
      persist(true)
      ui.showToast('工程已保存，请保留原视频文件','success')
    }
  }catch(e){message(e)}
}
async function openProject(){
  try{
    const data=await window.api.studioProjectOpen()
    if(!data)return
    let title=data.name, i=1
    while(projects.value.includes(title)||title===name.value)title=data.name+' '+(++i)
    open(title,'new')
    movie.value=data.movie
    if(data.cover)localStorage.setItem('cover.'+name.value,data.cover)
    select(0)
    persist(true)
  }catch(e){message(e)}
}
function select(i:number){
  video.value?.pause()
  ci.value=-1
  pos.value=Math.max(0,i)
  seek(shot.value?.start || 0)
}
function seek(t:number){
  time.value=Math.min(shot.value?.duration||0,Math.max(0,t))
  if(video.value?.readyState)video.value.currentTime=time.value
}
function tick(){
  const v=video.value
  if(!v || !shot.value)return
  time.value=v.currentTime
  if(!v.paused && v.currentTime>=shot.value.end) v.pause()
}
async function addVideo(){
  try{
    const input=await window.api.studioPick()
    if(!input)return
    const v=document.createElement('video')
    v.preload='metadata'
    await new Promise<void>((ok,fail)=>{
      v.onloadedmetadata=()=>ok()
      v.onerror=()=>fail('无法预览该编码，请选用 H.264 MP4')
      v.src='subclip-media://local/'+input.id
    })
    if(!Number.isFinite(v.duration))throw new Error('视频时长不可用')
    checkpoint()
    movie.value.shots.push({...input,duration:v.duration,start:0,end:v.duration,captions:[]})
    select(movie.value.shots.length-1)
  }catch(e){message(e)}
}
const wave=ref('')
const stepping=ref(false)
watch(()=>shot.value?.id,async id=>{
  wave.value=''
  if(!id)return
  const result=await window.api.studioWave(id).catch(()=>'')
  if(shot.value?.id===id)wave.value=result
},{immediate:true})
async function step(direction:number){
  if(!shot.value || stepping.value)return
  video.value?.pause()
  const id=shot.value.id, at=time.value
  stepping.value=true
  try{
    const target=await window.api.studioFrame(id,at,direction)
    if(shot.value?.id===id && time.value===at)seek(target)
  }catch(e){message(e)}finally{stepping.value=false}
}
function preset(save:boolean){
  if(save){
    localStorage.setItem('studio.preset',JSON.stringify({height:movie.value.height,burn:movie.value.burn}))
    ui.showToast('已保存输出尺寸和字幕选项','success')
  }else{
    const p=read<Pick<Movie,'height'|'burn'>|null>('preset',null)
    if(!p)return message('请先保存输出预设')
    movie.value.height=p.height
    movie.value.burn=p.burn
  }
}
const windowCancel = () => window.api.studioCancel()
function togglePlay(){
  const v=video.value
  if(!v)return
  if(!v.paused)return v.pause()
  if(time.value<shot.value.start || time.value>=shot.value.end)seek(shot.value.start)
  void v.play().catch(message)
}
function split(){
  const s=shot.value
  if(!(s.start<time.value&&s.end>time.value))return
  checkpoint()
  const right=copy(s)
  right.start=s.end=time.value
  movie.value.shots.splice(pos.value+1,0,right)
  select(pos.value+1)
}
function move(delta:number){
  const list=movie.value.shots, i=pos.value+delta
  if(!list[i])return
  checkpoint()
  list.splice(i,0,...list.splice(pos.value,1))
  select(i)
}
function favorite(){
  favorites.value.push(copy(shot.value))
  persist()
}
function insert(s:Shot,head:boolean){
  const list=movie.value.shots
  if(JSON.stringify(list[head?0:list.length-1])===JSON.stringify(s))return message('该位置已添加此片段')
  checkpoint()
  list.splice(head?0:list.length,0,copy(s))
  select(head?0:list.length-1)
}
async function importSubs(){
  const s=shot.value
  try{
    const cues=await window.api.studioSubtitles()
    if(!cues.length)return
    checkpoint()
    const track=1+s.captions.reduce((v,c)=>Math.max(v,c.track),0)
    for(const c of cues){
      if(c.end<=s.start || c.start>=s.end)continue
      s.captions.push({text:c.text,start:c.start,end:c.end,font:'Microsoft YaHei',size:64,
        color:'#ffffff',outline:3,x:960,y:930,track})
    }
    ui.showToast('已按源视频时间导入 '+s.captions.filter(c=>c.track===track).length+' 条字幕','info')
  }catch(e){message(e)}
}
function restoreSaved(){
  const manual=read<Movie|null>('project.'+name.value,null)
  if(!manual)return message('尚无手动保存版本')
  checkpoint()
  movie.value=manual
  select(0)
}
let moving:{x:number;start:number;end:number;scale:number;mode:string}|undefined
function startDrag(e:PointerEvent,mode:string){
  if(!cue.value)return
  checkpoint()
  const el=e.currentTarget as HTMLElement
  el.setPointerCapture(e.pointerId)
  moving={x:e.clientX,start:cue.value.start,end:cue.value.end,scale:shot.value.duration/el.parentElement!.clientWidth,mode}
}
function updateDrag(e:PointerEvent){
  const c=cue.value, m=moving
  if(!m||!c||!e.buttons)return
  const d=(e.clientX-m.x)*m.scale
  if(m.mode==='start')c.start=Math.min(m.end-.01,Math.max(0,m.start+d))
  else if(m.mode==='end')c.end=Math.max(m.start+.01,Math.min(shot.value.duration,m.end+d))
  else{
    const shift=Math.min(shot.value.duration-m.end,Math.max(-m.start,d))
    c.start=m.start+shift
    c.end=m.end+shift
  }
}
function caption(){
  const s=shot.value
  const t=Math.max(time.value,s.start)
  if(t>=s.end)return message('请将播放头移到片段内')
  checkpoint()
  ci.value=s.captions.push({text:'新字幕',start:t,end:Math.min(s.end,t+3),font:'Microsoft YaHei',size:64,color:'#ffffff',outline:3,x:960,y:930,track:1})-1
}
function drag(e:PointerEvent,c:Caption){
  if(!e.buttons)return
  const rect=(e.currentTarget as HTMLElement).parentElement!.getBoundingClientRect()
  c.x=Math.round(Math.min(1920,Math.max(0,(e.clientX-rect.left)/rect.width*1920)))
  c.y=Math.round(Math.min(1080,Math.max(0,(e.clientY-rect.top)/rect.height*1080)))
}
async function output(type:string){
  try{
    timeline(movie.value.shots)
    busy.value=true
    const snapshot=name.value+JSON.stringify(movie.value)
    const result=await window.api.studioExport(copy(movie.value),type)
    if(type==='mp4'&&result)publishedFile.value=snapshot
    if(result)ui.showToast(result,'success')
  } catch(e){message(e)} finally {busy.value=false}
}
function keys(e:KeyboardEvent){
  if(document.querySelector('dialog[open]') || cover.value || (e.target as Element)?.matches('input,textarea,select'))return
  if(e.ctrlKey && ['s','z','y'].includes(e.key)){
    e.preventDefault()
    e.stopPropagation()
    if(e.key==='s')persist(true)
    else restore(e.key==='z')
  }
}
onMounted(()=>window.addEventListener('keydown',keys,true))
onBeforeUnmount(()=>{persist();window.removeEventListener('keydown',keys,true)})
</script>
<template>
<section class="desk" :class="{ 'cover-mode':cover, 'post-mode':posting&&!cover }">
<header>
  <strong :title="name">{{name}}</strong><small>{{saved}}</small>
  <button @click="persist(true)">保存</button><button @click="restore(true)">撤销</button><button @click="restore(false)">重做</button>
  <nav class="desk-modes" aria-label="制作流程">
    <button :aria-pressed="!cover&&!posting" @click="switchDesk('edit')">剪辑</button>
    <button :aria-pressed="cover" @click="switchDesk('cover')">封面工作台</button>
    <button :aria-pressed="posting&&!cover" @click="switchDesk('post')">投稿</button>
  </nav>
  <span class="grow"></span>
  <template v-if="!cover&&!posting">
    <button v-for="t in ['srt','ass','mp4']" :key="t" :class="{accent:t==='mp4'}" :disabled="busy||!shot" @click="output(t)">导出 {{t.toUpperCase()}}</button>
    <button v-if="busy" @click="windowCancel">取消</button>
  </template>
</header>
<CoverDesk v-if="cover" :frame="video" :project="name" @bind="bound[name]=$event"/>
<aside v-else-if="posting" class="publish-form">
  <h3>投稿中心 · {{name}}</h3>
  <footer><button :disabled="busy" @click="connect">{{client||'连接 biliup'}}</button><button @click="official">打开 B 站创作中心</button></footer>
  <small>首次请在本机完成 biliup login 扫码，再选择可信客户端与该账号的 cookies.json。播放账号与投稿账号分别验证。</small>
  <strong>稿件信息</strong><input placeholder="稿件标题" v-model="post.title"/>
  <input placeholder="标签，用逗号分隔" v-model="post.tags"/>
  <textarea rows="4" placeholder="简介" v-model="post.desc"></textarea>
  <footer>分区 ID <input type="number" min="1" v-model.number="post.tid"/>
    <select v-model="post.original"><option :value="false">转载</option><option :value="true">自制</option></select></footer>
  <input v-if="!post.original" placeholder="转载来源" v-model="post.source"/>
  <img v-if="bound[name]" :src="bound[name]" alt="投稿封面" width="240"/>
  <small v-else>可在封面工作台绑定封面</small>
  <footer><button @click="savePost">保存投稿模板</button><button class="accent" :disabled="busy||!client" @click="submit">检查并确认投稿</button></footer>
  {{postStatus}}
</aside>
<div v-show="!cover&&!posting" class="layout">
<aside>
<h3>工程</h3><details class="project-tools"><summary>打开与管理工程</summary>
<footer><button @click="openProject">打开工程</button><button title="保存 .subclip 文件，引用本机素材库" @click="saveProject">导出工程</button></footer>
<select :value="name" @change="open(($event.target as HTMLSelectElement).value)"><option v-for="p in new Set([name,...projects])" :key="p">{{p}}</option></select>
<input v-model="newName" placeholder="新工程名称"/>
<div><button @click="open(newName,'new')">新建</button> <button @click="open(newName,'copy')">另存为</button></div>
<button @click="restoreSaved">恢复手动保存版本</button></details>
<h3>素材 <small>{{movie.shots.length}}</small></h3>
<button class="accent" @click="addVideo">＋ 添加素材</button>
<button v-for="(s,i) in movie.shots" :key="i" :class="{chosen:i===pos}" @click="select(i)">{{i+1}} · {{s.name}}</button>
<h3>片头与片尾 <small>{{favorites.length}}</small></h3><small v-if="!favorites.length">收藏一个选段，即可在其他工程中复用。</small>
<button :disabled="!shot" @click="favorite">收藏当前选段</button>
<div v-for="(s,i) in favorites" :key="i">{{s.name}} · {{(s.end-s.start).toFixed(1)}}s
<div><button @click="insert(s,true)">片头</button> <button @click="insert(s,false)">片尾</button> <button @click="favorites.splice(i,1);persist()">×</button></div></div>
</aside>
<main>
<div v-if="shot" class="monitor">
 <video crossorigin="anonymous" ref="video" :key="shot.id" :src="url(shot)" @loadedmetadata="seek(shot.start)" @timeupdate="tick" @error="message('视频文件不可用，请重新导入')"></video>
 <span v-for="c in active" :key="shot.captions.indexOf(c)" :style="{left:c.x/19.2+'%',top:c.y/10.8+'%',fontFamily:c.font,fontSize:c.size/19.2+'cqw',color:c.color,WebkitTextStroke:c.outline/9.6+'cqw black'}" @pointerdown="ci=shot.captions.indexOf(c);($event.currentTarget as HTMLElement).setPointerCapture($event.pointerId)" @pointermove="drag($event,c)">{{c.text}}</span>
</div>
<button v-else class="empty start-film" @click="addVideo"><span>＋</span><strong>导入本地视频</strong><small>MP4 · MOV · M4V · WebM</small></button>
<template v-if="shot">
<div v-if="cue" class="track">
  <div :style="{left:cue.start/shot.duration*100+'%',width:(cue.end-cue.start)/shot.duration*100+'%'}"
   @pointerdown="startDrag($event,($event.target as HTMLElement).dataset.edge||'move')" @pointermove="updateDrag" @pointerup="moving=undefined" @pointercancel="moving=undefined">
    <b data-edge="start"></b><span>{{cue.text}}</span><b data-edge="end"></b>
  </div>
</div>
<img v-if="wave" :src="wave" style="width:92%;height:32px;cursor:pointer" alt="原声音频波形" @click="seek(shot.duration*$event.offsetX/($event.currentTarget as HTMLElement).clientWidth)"/>
<input type="range" min="0" :max="shot.duration" step="0.001" :value="time" @input="seek(+($event.target as HTMLInputElement).value)"/>
<footer><button title="上一帧" @click="step(-1)">◀</button><button title="下一帧" @click="step(1)">▶</button><button @click="togglePlay">播放 / 暂停</button>{{time.toFixed(3)}} s
<button @click="shot.start=Math.min(time,shot.end-0.01)">入点</button>
<button @click="shot.end=Math.max(time,shot.start+0.01)">出点</button>
<button @click="split">分割</button><button class="accent" @click="caption">＋ 字幕</button></footer>
</template>
</main>
<aside>
<h3>成片设置</h3>
<select v-model="movie.height"><option :value="1080">1080P · 30 fps</option><option :value="720">720P · 30 fps</option></select>
<label><input type="checkbox" v-model="movie.burn"/> 压制字幕</label><footer><button @click="preset(true)">保存预设</button><button @click="preset(false)">套用预设</button></footer><small v-if="!shot">添加视频后，可在这里调整片段范围和字幕样式。</small>
<template v-if="shot">
<h3>片段范围 · 秒</h3>
<footer><input type="number" v-model.number="shot.start" step=".01" min="0"/><input type="number" v-model.number="shot.end" step=".01" :max="shot.duration"/></footer>
<h3>字幕轨道</h3><button @click="importSubs">导入 SRT / VTT</button>
<button v-for="(c,i) in shot.captions" :key="i" :class="{chosen:i===ci}" @click="ci=i;seek(c.start)">{{c.track}} · {{Number(c.start).toFixed(2)}}　{{c.text}}</button>
<template v-if="cue">
<textarea aria-label="字幕正文" rows="3" v-model="cue.text"></textarea>
<small>开始 / 结束（秒）</small><footer><input type="number" v-model.number="cue.start" step=".01"/><input type="number" v-model.number="cue.end" step=".01"/></footer>
<label>字体 <input v-model="cue.font" aria-label="字体"/></label>
<label>字号 <input type="number" v-model.number="cue.size" min="8" max="300"/></label>
<label>颜色 <input type="color" v-model="cue.color"/></label>
<label>描边 <input type="number" v-model.number="cue.outline" min="0" max="24"/></label>
<label>轨道 <input type="number" v-model.number="cue.track" min="1" max="8"/></label>
<footer>X<input type="number" v-model.number="cue.x"/>Y<input type="number" v-model.number="cue.y"/></footer>
<button @click="shot.captions.splice(ci,1);ci=-1">删除字幕</button>
</template></template>
</aside>
<section class="timeline">
<footer><strong>主轨</strong> {{duration.toFixed(2)}} 秒 <button @click="move(-1)">← 前移</button><button @click="move(1)">后移 →</button><button :disabled="!shot" @click="movie.shots.splice(pos,1);select(pos-1)">删除片段</button></footer>
<div v-if="!movie.shots.length" class="empty-strip">添加视频后，片段会按播放顺序排列在这里</div><div v-else class="strip"><button v-for="(s,i) in movie.shots" :key="i" :class="{chosen:i===pos}" :style="{flexGrow:s.end-s.start}" @click="select(i)">{{s.name}}<br>{{(s.end-s.start).toFixed(2)}}s</button></div>
</section>
</div>
</section>
</template>
<style scoped>
.desk{flex:1;min-width:0;display:flex;flex-direction:column;background:var(--bg);color:var(--text);gap:10px;font-size:13px}
.layout{display:grid;grid-template-columns:clamp(218px,17vw,300px) minmax(0,1fr) clamp(244px,20vw,330px);grid-template-rows:minmax(0,1fr) clamp(130px,17vh,190px);flex:1;min-height:0;gap:10px}
.desk :deep(button),.desk :deep(input:not([type=range],[type=checkbox],[type=color])),.desk :deep(select),.desk :deep(textarea){background:var(--panel-2);color:var(--text);border:1px solid transparent;padding:7px 10px;border-radius:6px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.desk :deep(button){cursor:pointer}.desk :deep(button:disabled){opacity:.42}.desk :deep(button:hover),.desk :deep(.chosen){border-color:#54dbc5}
.desk :deep(.accent){background:var(--accent-solid);color:white;font-weight:600}
.desk :deep(header),.desk :deep(footer),.strip{display:flex;align-items:center;gap:8px}
header,.timeline,aside{padding:12px;background:var(--panel)}
aside,main{display:flex;flex-direction:column;gap:8px;overflow:auto}
aside>*{flex-shrink:0}aside label{display:flex;align-items:center;gap:9px}aside label input[type=number]{width:85px}
h3{font-size:13px;margin:10px 0 4px;color:var(--text-dim)}
main{align-items:center;justify-content:center;container-type:size}
.monitor,.empty{width:min(96%,calc((100cqh - 200px)*16/9));aspect-ratio:16/9;background:#050507;position:relative;overflow:hidden;container-type:inline-size}
video{width:100%;height:100%;object-fit:contain}
.monitor span{position:absolute;white-space:pre;transform:translate(-50%,-50%);cursor:move;paint-order:stroke fill;user-select:none;touch-action:none}
main input{width:92%;accent-color:#59ddc8}
.track{position:relative;width:92%;height:25px;background:#242b35;overflow:hidden;flex-shrink:0}
.track div{position:absolute;top:0;bottom:0;background:#8054bf;display:flex;min-width:22px;cursor:move;user-select:none;touch-action:none}
.track b{width:6px;background:#c9a9fc;cursor:ew-resize;flex-shrink:0}
.track span{flex:1;white-space:nowrap;overflow:hidden;line-height:25px;text-align:center}
.timeline{grid-column:1/-1;overflow:auto}.strip{margin-top:12px;gap:3px}.strip button{background:var(--accent-soft);min-width:96px;height:66px;text-align:left}
</style>
