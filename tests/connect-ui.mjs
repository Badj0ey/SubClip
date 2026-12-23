import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import {parse,compileScript} from 'vue/compiler-sfc'
import {transformSync} from 'esbuild'
import {createRenderer,reactive,nextTick} from 'vue'

const require=createRequire(import.meta.url)
const filename='src/renderer/src/components/ConnectDesk.vue'
const {descriptor}=parse(readFileSync(filename,'utf8'),{filename})
const code=compileScript(descriptor,{id:'setup-test',inlineTemplate:true}).content
const js=transformSync(code,{format:'cjs',loader:'ts'}).code
const node=type=>({type,props:{},children:[],text:'',open:false,addEventListener(event,fn){this.props[event]=fn},showModal(){this.open=true},close(){this.open=false}})
const renderer=createRenderer({
  createElement:node,createText:text=>({...node('text'),text}),createComment:()=>node('comment'),
  setElementText(n,text){n.text=text;n.children=[]},setText(n,text){n.text=text},
  insert(n,parent,anchor){n.parent=parent;parent.children.splice(anchor?parent.children.indexOf(anchor):parent.children.length,0,n)},
  patchProp(n,k,_,v){n.props[k]=v},remove(n){const list=n.parent.children;list.splice(list.indexOf(n),1)},
  parentNode:n=>n.parent,nextSibling:n=>n.parent.children[n.parent.children.indexOf(n)+1]
})
const flatten=n=>[n,...n.children.flatMap(flatten)]
const label=n=>flatten(n).map(x=>x.text).join('').trim()
const settle=async()=>{await new Promise(resolve=>setImmediate(resolve));await nextTick()}
const storage=new Map()
globalThis.localStorage={getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)}
async function setup(cookie,status={}){
  const ui=reactive({pluginOnline:false,view:'home'})
  const settings=reactive({settings:{secretSet:{biliCookie:cookie},bridgeToken:'test-pairing',port:9999},load:async()=>{settings.settings.secretSet.biliCookie=true}})
  let copied=''
  globalThis.window={api:{
    loginStatus:async()=>status,
    scanLogin:async()=>{status={loggedIn:true,name:'tester',uid:42};return {ok:true,message:'成功'}},
    userscript:async()=>({content:'test-script'}),copyText:async text=>{copied=text;return true}
  }}
  const mod={exports:{}}
  const deps={'../stores/settings':{useSettingsStore:()=>settings},'../stores/ui':{useUiStore:()=>ui},
    '../store':{loadBridgeStatus:async()=>{}},'./UiIcon.vue':{render:()=>null}}
  new Function('require','module',js)(id=>deps[id]??require(id),mod)
  const root=node('root')
  const app=renderer.createApp(mod.exports.default)
  app.mount(root)
  await settle()
  const find=type=>flatten(root).find(n=>n.type===type)
  const click=async text=>{
    const b=flatten(root).find(n=>n.type==='button' && label(n)===text)
    assert.ok(b,'找不到按钮 '+text)
    await b.props.onClick()
    await settle()
  }
  return {app,root,dialog:find('dialog'),ui,click,copied:()=>copied}
}
let s=await setup(false)
assert.ok(s.dialog.open)
await s.click('打开 B 站扫码登录')
assert.match(label(s.root),/tester/)
await s.click('复制安装脚本')
assert.equal(s.copied(),'test-script')
await s.click('复制配对令牌')
assert.equal(s.copied(),'test-pairing')
assert.equal(s.ui.pluginOnline,false)
s.ui.pluginOnline=true
await settle()
assert.match(label(s.root),/插件已连接/)
await s.click('进入工作台')
assert.equal(s.dialog.open,false)
s.app.unmount()
for(const [cookie,status,expected] of [[true,{loggedIn:true},false],[false,{},true],[true,{unknown:true},false],[true,{loggedIn:false},true]]){
  s=await setup(cookie,status)
  assert.equal(s.dialog.open,expected)
  s.app.unmount()
}
storage.set('subclip.skipSetup','yes')
s=await setup(false)
assert.equal(s.dialog.open,false)
await s.click('安装插件')
assert.equal(s.dialog.open,true)
s.app.unmount()
console.log('ConnectDesk: onboarding, account state, script copy, connection and preferences passed')
