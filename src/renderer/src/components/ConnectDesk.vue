<script setup lang="ts">
import { ref, computed, onMounted, watch } from 'vue'
import { useSettingsStore } from '../stores/settings'
import { useUiStore } from '../stores/ui'
import { loadBridgeStatus } from '../store'
import UiIcon from './UiIcon.vue'

const settings=useSettingsStore()
const ui=useUiStore()
const modal=ref<HTMLDialogElement>()
const account=ref<Awaited<ReturnType<typeof window.api.loginStatus>>>({loggedIn:false})
const hasCookie=computed(()=>Boolean(settings.settings?.secretSet?.biliCookie))
const busy=ref(false)
const tab=ref<'account'|'script'>('account')
const notice=ref('')
const copied=ref(false)
const token=computed(()=>settings.settings?.bridgeToken)
async function copyPairing(){
  try{
    if(!token.value || !await window.api.copyText(token.value))throw Error()
    notice.value='已复制配对令牌，请粘贴到视频页「剪 → 连接设置」，请勿分享给其他人。'
  }catch{notice.value='无法复制令牌，请在设置中查看浏览器插件。'}
}
const skip=ref(localStorage.getItem('subclip.skipSetup')==='yes')
const label=computed(()=>account.value.loggedIn ? account.value.name || '已登录' : !hasCookie.value ? '扫码登录' : account.value.unknown ? '检查账号' : '重新登录')
let request=0
async function refresh(){
  const id=++request
  if (!hasCookie.value){account.value={loggedIn:false};return}
  const info=await window.api.loginStatus().catch(()=>({loggedIn:false,unknown:true}))
  if(id===request) account.value=info
}
watch(hasCookie,refresh)
watch(()=>ui.view,(view,from)=>{ if(from==='settings'&&view!=='settings')void refresh() })
function open(which:'account'|'script'){
  tab.value=which
  notice.value=''
  if(!modal.value?.open)modal.value?.showModal()
  void loadBridgeStatus()
  if(!busy.value)void refresh()
}
function dismiss(){
  localStorage.setItem('subclip.setupSeen','1')
  localStorage.setItem('subclip.skipSetup',skip.value?'yes':'no')
  modal.value?.close()
}
async function scan(){
  busy.value=true
  notice.value=''
  try{
    const result=await window.api.scanLogin()
    if(result.ok){
      await settings.load()
      await refresh()
      if(account.value.loggedIn && !ui.pluginOnline)tab.value='script'
    }
    notice.value=result.message
  }catch{notice.value='无法打开扫码窗口，请重试或前往设置检查账号。'}
  finally{busy.value=false}
}
async function plugin(action:'copy'|'folder'|'site'|'check'){
  try{
    if(action==='check'){
      await loadBridgeStatus()
      notice.value=ui.pluginOnline?'已收到浏览器连接。':'未检测到连接。请打开 B 站视频页，刷新后重试。'
    }else if(action==='copy'){
      const {content}=await window.api.userscript()
      if(!content || !await window.api.copyText(content))throw Error()
      copied.value=true
      notice.value='脚本已复制。请在篡改猴中新建脚本，全选替换后保存。'
    }else if(action==='folder'){
      if(!await window.api.revealUserscript())throw Error()
    }else await window.api.openExternal('https://www.tampermonkey.net/')
  }catch{notice.value='操作未完成，请到设置的浏览器脚本页检查文件和连接。'}
}
onMounted(async()=>{
  const first=!localStorage.getItem('subclip.setupSeen')
  if(!hasCookie.value){
    if(first||!skip.value)open('account')
  }else if(first){
    open(ui.pluginOnline?'account':'script')
  }
  else if(hasCookie.value){
    await refresh()
    if(!account.value.loggedIn&&!account.value.unknown&&!skip.value&&!modal.value?.open)open('account')
  }
})
</script>

<template>
<div class="links">
  <button class="connect" :title="ui.pluginTitle" @click="open('script')"><i :class="{live:ui.pluginOnline}"></i>{{ui.pluginOnline?'插件已连接':'安装插件'}}</button>
  <button class="connect account" :title="label" @click="open('account')"><UiIcon :name="account.loggedIn?'check':'scan'" :size="17"/><span>{{label}}</span></button>
</div>
<dialog ref="modal" aria-labelledby="setup-title" class="setup" @cancel.prevent="dismiss" @keydown.stop>
  <header><span class="eyebrow">SUBCLIP　/　连接设置</span><button class="header-icon" aria-label="关闭" @click="dismiss"><UiIcon name="close"/></button></header>
  <h2 id="setup-title">连接你的 B 站工作区</h2>
  <p>登录后可获取账号有权限的画质。只剪本地视频可以跳过。</p>
  <nav>
    <button v-for="key in (['account','script'] as const)" :key="key" :aria-pressed="tab===key" @click="tab=key;notice=''">
      <UiIcon :name="key==='account'?'scan':'plugin'" :size="20"/>
      {{key==='account'?'扫码登录':'浏览器插件'}}
      <small>{{key==='account'?(account.loggedIn?'已登录':'B 站账号'):(ui.pluginOnline?'已连接':'可选')}}</small>
    </button>
  </nav>
  <article v-if="tab==='account'">
    <h3>{{account.loggedIn ? label+' · UID '+(account.uid||'—') : '用哔哩哔哩 App 扫码'}}</h3>
    <p>{{account.loggedIn?'切换账号后请重新获取视频画质。':account.unknown?'网络暂时不可用，无法验证现有账号。':'打开官方登录页，用手机扫码并确认。登录凭证保存在本机，无需手动复制。'}}</p>
    <button class="btn primary" :disabled="busy" @click="scan">{{busy?'等待手机确认…':account.loggedIn?'切换账号':'打开 B 站扫码登录'}}</button>
    <button class="btn" @click="open('script')">安装浏览器插件</button>
  </article>
  <article v-else>
    <h3>在视频页直接发送字幕</h3>
    <ol>
      <li>安装 <button class="link" @click="plugin('site')">篡改猴 ↗</button>，已有扩展可跳过。</li>
      <li>复制脚本，在篡改猴中选择「添加新脚本」，全选替换后保存。</li>
      <li>刷新视频页，允许本地网络访问。<template v-if="token">在「剪 → 连接设置」填入配对令牌。</template>端口 {{settings.settings?.port}}。</li>
    </ol>
    <button class="btn primary" @click="plugin('copy')">{{copied?'再次复制脚本':'复制安装脚本'}}</button>
    <button class="btn" @click="plugin('folder')">脚本目录</button>
    <button v-if="token" class="btn" @click="copyPairing">复制配对令牌</button>
    <button class="btn" @click="plugin('check')">检查连接</button>
  </article>
  <div role="status" class="result">{{notice}}</div>
  <footer><label><input type="checkbox" v-model="skip"> 下次启动不再提醒</label>
    <button class="link" @click="dismiss();ui.setView('settings')">详细设置</button>
    <button class="btn" @click="dismiss">{{account.loggedIn?'进入工作台':'暂时跳过'}}</button>
  </footer>
</dialog>
</template>
<style scoped>
.links,.connect,.setup header,footer,nav,nav button,footer label{display:flex;align-items:center;gap:8px}
.connect,.link,nav button{border:0;background:none;color:var(--text-dim);cursor:pointer}
.connect{font-size:13px;font-weight:600;white-space:nowrap;height:34px;border-radius:10px;padding:0 10px}
.connect:hover{background:var(--row-hover)}.connect i{height:7px;width:7px;border-radius:50%;background:var(--warn)}
.connect i.live{background:var(--success)}.account,.link{color:var(--accent)}.account{background:var(--accent-soft)}
.account span{max-width:90px;overflow:hidden;text-overflow:ellipsis}
.setup{margin:auto;padding:22px 30px 26px;max-width:94vw;width:580px;max-height:94vh;border-radius:24px;background:var(--panel);color:var(--text);border:1px solid var(--border);box-shadow:var(--shadow-lg)}
.setup::backdrop{background:#030914a6;backdrop-filter:blur(7px)}
header{justify-content:space-between}h2{margin:12px 0 6px;font-size:26px}h3{font-size:16px;margin:0}
p,ol,.result,label{color:var(--text-dim);font-size:13px;line-height:1.85}p{margin:6px 0 16px}ol{padding-left:20px}
nav button{flex:1;padding:14px;border:1px solid var(--border);border-radius:13px;font-weight:600}
nav button[aria-pressed=true]{color:var(--accent);background:var(--accent-soft);border-color:var(--accent)}
small{margin-left:auto;font-size:11px}article{padding:23px 0 12px}article .btn{margin:4px 8px 0 0}
.result{min-height:28px;color:var(--accent)}footer{border-top:1px solid var(--border);padding-top:16px}footer label{margin-right:auto}
@media(max-width:1260px){.connect{padding:0 7px}.links{gap:3px}.account span{max-width:64px}}
</style>
