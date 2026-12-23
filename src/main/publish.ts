import { dialog, ipcMain, shell } from 'electron'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { basename, dirname, join } from 'node:path'
import { readFile, writeFile, mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { probeLogin } from './bilibili'
import { loadSettings } from './settings'
import type { Submission } from '@shared/studio'

const run = promisify(execFile)

export function uploadArgs(meta: Submission, file: string, account: string, cover?: string): string[] {
  if (!meta.title.trim() || !meta.tags.trim() || !Number.isInteger(meta.tid) || meta.tid < 1)
    throw new Error('请填写标题、标签和分区编号')
  if (!meta.original && !meta.source.trim()) throw new Error('转载稿件需填写来源')
  const args=['-u',account,'upload','--title='+meta.title.trim(),'--tid='+meta.tid,
    '--tag='+meta.tags.replaceAll('，',','),'--desc='+meta.desc,'--copyright='+(meta.original?'1':'2')]
  if(!meta.original)args.push('--source='+meta.source.trim())
  if(cover)args.push('--cover='+cover)
  return [...args,file]
}

async function accountInfo(path:string) {
  const doc=JSON.parse(await readFile(path,'utf8'))
  const list=doc?.cookie_info?.cookies
  if(!Array.isArray(list))throw new Error('请选择 biliup 登录生成的账号文件')
  const session=list.find(c=>c.name==='SESSDATA')?.value
  if(!session)throw new Error('投稿账号缺少有效登录信息')
  const info=await probeLogin('SESSDATA='+session)
  if(info.state!=='in'||!info.uid)throw new Error('投稿账号无法验证，请重新登录 biliup')
  return info
}

export function registerPublish(getMovie:()=>string|undefined) {
  let client='',account='',sending=false
  const attempted=new Set<string>()
  ipcMain.handle('publish:official',()=>shell.openExternal('https://member.bilibili.com/platform/upload/video/frame'))
  ipcMain.handle('publish:configure',async()=>{
    if(sending)throw new Error('投稿期间不可切换账号')
    const exe=(await dialog.showOpenDialog({title:'选择可信的 biliup.exe 客户端',filters:[{name:'biliup.exe',extensions:['exe']}]})).filePaths[0]
    if(!exe)return ''
    if(basename(exe).toLowerCase()!=='biliup.exe')throw new Error('请选择 biliup.exe')
    const path=(await dialog.showOpenDialog({title:'选择 biliup 扫码生成的 cookies.json',filters:[{name:'biliup 账号',extensions:['json']}]})).filePaths[0]
    if(!path)return ''
    const info=await accountInfo(path)
    const confirm=await dialog.showMessageBox({type:'question',message:'使用以下本地程序处理投稿？',detail:exe+'\n仅使用可信来源的客户端。',buttons:['取消','使用此客户端'],cancelId:0,defaultId:0})
    if(confirm.response!==1)return ''
    const help=await run(exe,['upload','--help'],{windowsHide:true,timeout:10000,cwd:dirname(exe)})
    if(!['--copyright','--source','--title','--tag','--tid','--desc','--cover'].every(k=>(help.stdout+help.stderr).includes(k)))
      throw new Error('当前 biliup 版本的投稿选项不兼容')
    client=exe
    account=path
    return (info.name||'B站账号')+' · UID '+info.uid
  })
  ipcMain.handle('publish:send',async(_,meta:Submission, image?:string)=>{
    if(sending)throw new Error('已有投稿正在执行')
    if(!client||!account)throw new Error('请先连接 biliup 投稿账号')
    const file=getMovie()
    if(!file)throw new Error('请先从剪辑台导出 MP4')
    sending=true
    let tmp=''
    try{
      const info=await accountInfo(account)
      const cookie=loadSettings().biliCookie
      const playback=cookie?await probeLogin(cookie):undefined
      const key=[file,(await stat(file)).mtimeMs,info.uid].join('|')
      if(attempted.has(key))throw new Error('本次会话已尝试提交该文件，请先检查创作中心，避免重复投稿')
      tmp=await mkdtemp(join(tmpdir(),'subclip-post-'))
      let cover:string|undefined
      if(image){
        if(!image.startsWith('data:image/jpeg;base64,')||image.length>10000000)throw new Error('封面格式或大小不合适')
        cover=join(tmp,'cover.jpg')
        await writeFile(cover,Buffer.from(image.split(',')[1],'base64'))
      }
      const args=uploadArgs(meta,file,account,cover)
      const detail=['投稿账号 '+info.name+' · UID '+info.uid,
        playback?.uid && playback.uid!==info.uid?'注意：与播放账号不同':'',
        file,meta.title,'分区 '+meta.tid+' · '+(meta.original?'自制':'转载 '+meta.source),
        '标签 '+meta.tags,meta.desc,cover?'使用工作台封面':'未指定封面'].filter(Boolean).join('\n')
      const confirmation=await dialog.showMessageBox({type:'question',message:'确认向 B 站提交该稿件？',detail,buttons:['取消','确认投稿'],defaultId:0,cancelId:0})
      if(confirmation.response!==1)return ''
      if((await accountInfo(account)).uid!==info.uid || [file,(await stat(file)).mtimeMs,info.uid].join('|')!==key)
        throw new Error('账号或文件已改变，请重新确认')
      attempted.add(key)
      try{
        const {stdout,stderr}=await run(client,args,{windowsHide:true,cwd:tmp,maxBuffer:16*1024*1024})
        const ids=(stdout+'\n'+stderr).match(/\bBV[a-zA-Z0-9]{10}\b/g)
        if(ids?.length && !meta.source.includes(ids[ids.length-1]))return '客户端返回稿件号 '+ids[ids.length-1]+'，请查看审核状态'
      }catch{ /* 客户端原始错误可能含登录信息，禁止回传 */ }
      return '提交结果待核实，请在创作中心检查，切勿重复上传'
    }finally{
      sending=false
      if(tmp)await rm(tmp,{recursive:true,force:true}).catch(()=>undefined)
    }
  })
}
