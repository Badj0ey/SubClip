import {createRequire} from 'node:module'
import {EventEmitter} from 'node:events'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const require=createRequire(import.meta.url)
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'subclip-login-test-'))
const native=path.join(dir,'node_modules/electron/index.js')
const original=globalThis.fetch
try{
  fs.mkdirSync(path.dirname(native),{recursive:true})
  fs.writeFileSync(native,'module.exports={}')
  const mock=require(native)
  let closed=false, cleared=0, mode='ok'
  mock.app={getPath:()=>dir}
  mock.safeStorage={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()}
  mock.session={fromPartition:id=>{
    assert.ok(!id.includes('persist:'))
    return {
      setPermissionRequestHandler(){},setPermissionCheckHandler(){},on(){},
      clearStorageData:async()=>{cleared++},
      cookies:{get:async({url})=>{
        assert.equal(new URL(url).hostname,'api.bilibili.com')
        return [{name:'SESSDATA',value:'mock-'+mode,httpOnly:true}]
      }}
    }
  }}
  mock.BrowserWindow=class extends EventEmitter {
    constructor(opts){
      super()
      closed=false
      assert.equal(opts.webPreferences.sandbox,true)
      assert.equal(opts.webPreferences.nodeIntegration,false)
      this.webContents=new EventEmitter()
      this.webContents.setWindowOpenHandler=()=>{}
    }
    isDestroyed(){return closed}
    destroy(){closed=true;this.emit('closed')}
    async loadURL(url){
      assert.equal(new URL(url).hostname,'passport.bilibili.com')
      if(mode==='cancel')this.destroy()
    }
  }
  globalThis.fetch=async(url,options)=>{
    assert.equal(options.headers.Cookie,'SESSDATA=mock-'+mode)
    return Response.json(mode==='ok'?{code:0,data:{mid:42,isLogin:true,uname:'示例'}}:{code:-101})
  }
  const out=path.join(dir,'login.cjs')
  require('esbuild').buildSync({entryPoints:['src/main/loginWindow.ts'],platform:'node',bundle:true,external:['electron'],alias:{'@shared':'./src/shared'},outfile:out})
  const {loginWithBili}=require(out)
  const file=path.join(dir,'settings.json')
  assert.equal((await loginWithBili({})).ok,true)
  const saved=fs.readFileSync(file,'utf8')
  assert.ok(!saved.includes('mock-ok'))
  assert.equal(JSON.parse(saved).browserSync,false)
  for(mode of ['invalid','cancel']){
    assert.equal((await loginWithBili({})).ok,false)
    assert.equal(fs.readFileSync(file,'utf8'),saved)
  }
  assert.equal(cleared,3)
  console.log('扫码登录模拟测试通过：复验、关闭浏览器同步、拒绝失效会话、取消和清理')
}finally{
  globalThis.fetch=original
  fs.rmSync(dir,{recursive:true,force:true})
}
