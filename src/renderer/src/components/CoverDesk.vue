<script setup lang="ts">
import { computed, ref, watch, onMounted } from 'vue'
import { useUiStore } from '../stores/ui'
const props=defineProps<{project:string;frame?:HTMLVideoElement}>()
const ui=useUiStore()
const canvas=ref<HTMLCanvasElement>()
const emit=defineEmits<{ bind:[image:string] }>()
async function bind(){
  await paint()
  emit('bind',canvas.value!.toDataURL('image/jpeg',.9))
  ui.showToast('已绑定当前封面快照','success')
}
const guide=ref(true)
const crop=ref(240)
const key='cover.'+props.project
function layer(text:string,src=''){
  return {text,src,x:960,y:540,size:src?1920:110,font:'Microsoft YaHei',color:'#ffffff',edge:6,angle:0,visible:true,locked:false}
}
type Layer=ReturnType<typeof layer>
const layers=ref<Layer[]>(JSON.parse(localStorage.getItem(key)||'[]'))
const index=ref(layers.value.length-1)
const current=computed(()=>layers.value[index.value])
const cache=new Map<string,HTMLImageElement>()
let sequence=0
async function paint(){
  const ticket=++sequence
  const ctx=canvas.value?.getContext('2d')
  if(!ctx)return
  for(const l of layers.value){
    if(!l.src || cache.get(l.src)?.naturalWidth)continue
    const img=new Image()
    img.src=l.src
    try{await img.decode();cache.set(l.src,img)}catch{ui.showToast('图片无法读取','error')}
    if(ticket!==sequence)return
  }
  ctx.fillStyle='#10151e';ctx.fillRect(0,0,1920,1080)
  for(const l of layers.value){
    if(!l.visible)continue
    ctx.save()
    ctx.translate(l.x,l.y)
    ctx.rotate(l.angle*Math.PI/180)
    const img=cache.get(l.src)
    if(img){
      const h=l.size*img.height/img.width
      ctx.drawImage(img,-l.size/2,-h/2,l.size,h)
    }else if(!l.src){
      ctx.font='bold '+l.size+'px "'+l.font+'"'
      ctx.fillStyle=l.color;ctx.lineWidth=l.edge*2;ctx.strokeStyle='#000';ctx.lineJoin='round'
      ctx.textAlign='center';ctx.textBaseline='middle'
      l.text.split('\n').forEach((line,i)=>{
        if(l.edge)ctx.strokeText(line,0,i*l.size*1.2)
        ctx.fillText(line,0,i*l.size*1.2)
      })
    }
    ctx.restore()
  }
}
function save(k=key){
  try{localStorage.setItem(k,JSON.stringify(layers.value))}
  catch{ui.showToast('本地空间不足，封面未保存，请导出图片','error')}
}
watch(layers,()=>{void paint();save()},{deep:true})
onMounted(paint)
function add(l:Layer){
  index.value=layers.value.push(l)-1
}
function capture(){
  if(!props.frame?.videoWidth)return
  const source=props.frame
  const c=document.createElement('canvas')
  c.width=1920;c.height=1080
  const scale=Math.max(1920/source.videoWidth,1080/source.videoHeight)
  const w=source.videoWidth*scale,h=source.videoHeight*scale
  c.getContext('2d')!.drawImage(source,(1920-w)/2,(1080-h)/2,w,h)
  try{layers.value.unshift(layer('视频截帧',c.toDataURL('image/jpeg',.9)));index.value=0}
  catch{ui.showToast('该视频不允许截帧，请导入本地图片','error')}
}
async function upload(e:Event){
  const input=e.target as HTMLInputElement
  const file=input.files?.[0]
  if(!file)return
  input.value=''
  const reader=new FileReader()
  reader.onload=()=>add(layer(file.name,String(reader.result)))
  reader.readAsDataURL(file)
}
function move(step:number){
  const i=index.value+step
  if(!layers.value[i])return
  layers.value.splice(i,0,...layers.value.splice(index.value,1))
  index.value=i
}
function drag(e:PointerEvent){
  const c=current.value
  if(!c || c.locked || !e.buttons)return
  const box=canvas.value!.getBoundingClientRect()
  c.x=Math.round((e.clientX-box.left)*1920/box.width)
  c.y=Math.round((e.clientY-box.top)*1080/box.height)
}
async function output(narrow:boolean){
  await paint()
  const c=document.createElement('canvas')
  c.width=narrow?1440:1920;c.height=1080
  c.getContext('2d')!.drawImage(canvas.value!,narrow?-crop.value:0,0)
  const a=document.createElement('a')
  a.href=c.toDataURL('image/png')
  a.download=props.project+(narrow?'-4x3':'-16x9')+'.png'
  a.click()
}
function apply(){
  const data=localStorage.getItem('studio-cover-template')
  if(!data)return ui.showToast('请先保存模板','info')
  layers.value=JSON.parse(data)
  index.value=layers.value.length-1
}
</script>
<template>
<div class="cover">
<aside>
<strong>封面工作台</strong><button class="accent" @click="bind">用作投稿封面</button>
<button :disabled="!frame?.videoWidth" @click="capture">截取当前画面</button>
<label class="add-image">＋ 添加图片<input type="file" accept="image/png,image/jpeg" @change="upload"/></label>
<button @click="add(layer('输入标题'))">＋ 添加文字</button>
<strong>图层 · {{layers.length}}</strong><button v-for="(l,i) in layers" :key="i" :class="{chosen:i===index}" @click="index=i">{{l.visible?'':'隐藏 · '}}{{l.text}}</button>
<footer v-if="current"><button @click="move(1)">上移</button><button @click="move(-1)">下移</button><button @click="layers.splice(index,1);index--">删除</button></footer>
<button @click="save('studio-cover-template')">保存为常用模板</button><button @click="apply">套用模板</button>
</aside>
<main>
<div class="art"><canvas width="1920" height="1080" ref="canvas" @pointerdown="canvas?.setPointerCapture($event.pointerId)" @pointermove="drag"></canvas>
<div v-if="guide" class="safe" :style="{left:crop/19.2+'%'}"></div></div>
<footer><label><input type="checkbox" v-model="guide"/>4:3 安全区</label><input type="range" min="0" max="480" v-model.number="crop"/>
<button @click="output(true)">导出 4:3</button><button class="accent" @click="output(false)">导出 16:9</button></footer>
</main>
<aside v-if="!current"><strong>图层属性</strong><p>截取视频画面，或从左侧添加图片和文字。选中图层后可在画布上拖动。</p></aside>
<aside v-else>
<strong>图层属性</strong>
<label><input type="checkbox" v-model="current.visible"/> 显示</label>
<label><input type="checkbox" v-model="current.locked"/> 锁定位置</label>
<template v-if="!current.src">
<textarea v-model="current.text"></textarea>
<label>字体<input v-model="current.font" aria-label="字体"/></label>
<label>文字颜色 <input type="color" v-model="current.color"/></label>
<label>描边 <input type="range" min="0" max="30" v-model.number="current.edge"/></label>
</template>
<label>{{current.src?'图片宽度':'字号'}} <input type="number" min="1" v-model.number="current.size"/></label>
<label>旋转 <input type="range" min="-180" max="180" v-model.number="current.angle"/></label>
<label>X <input :disabled="current.locked" type="number" v-model.number="current.x"/></label>
<label>Y <input :disabled="current.locked" type="number" v-model.number="current.y"/></label>
</aside>
</div>
</template>
<style scoped>
.cover{display:grid;grid-template-columns:clamp(218px,17vw,300px) minmax(0,1fr) clamp(244px,20vw,330px);gap:10px;flex:1;min-height:0}
aside,main{display:flex;flex-direction:column;padding:16px;gap:12px;overflow:auto}
aside{background:var(--panel)}aside>*{flex-shrink:0}main{align-items:center;justify-content:center;container-type:size}
.art{width:min(96%,calc((100cqh - 96px)*16/9));position:relative;overflow:hidden}
canvas{width:100%;display:block;touch-action:none;cursor:move}
.safe{position:absolute;top:0;bottom:0;width:75%;border:1px dashed #6fffe4;box-shadow:0 0 0 100vw #0008;pointer-events:none}
label{display:flex;gap:8px;align-items:center;cursor:pointer}
input{max-width:120px}input[type=file]{width:94px}
</style>
