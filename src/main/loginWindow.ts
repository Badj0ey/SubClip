import { BrowserWindow, safeStorage, session } from 'electron'
import { randomUUID } from 'node:crypto'
import { probeLogin } from './bilibili'
import { loadSettings, saveSettings } from './settings'

let active = false

export async function loginWithBili(parent: BrowserWindow): Promise<{ ok: boolean; message: string }> {
  if (active) return { ok: false, message: '请先完成当前登录' }
  if (!safeStorage.isEncryptionAvailable()) return { ok: false, message: '系统安全存储不可用，无法保存登录状态' }
  const previous = loadSettings().biliCookie
  const isolated = session.fromPartition('scan-' + randomUUID(), { cache: false })
  isolated.setPermissionRequestHandler((_wc, _permission, cb) => cb(false))
  isolated.setPermissionCheckHandler(() => false)
  isolated.on('will-download', event => event.preventDefault())
  const win = new BrowserWindow({
    parent, modal: true, width: 1040, height: 740, autoHideMenuBar: true,
    webPreferences: { session: isolated, sandbox: true, contextIsolation: true, nodeIntegration: false }
  })
  active = true
  try {
    return await new Promise<{ ok: boolean; message: string }>(resolve => {
      let done = false
      let busy = false
      let pending = false
      const poll = setInterval(check, 1200)
      const timeout = setTimeout(() => finish(false, '登录超时，请重新扫码'), 300000)
      function finish(ok: boolean, message: string): void {
        if (done) return
        done = true
        clearInterval(poll)
        clearTimeout(timeout)
        resolve({ ok, message })
        if (!win.isDestroyed()) win.destroy()
      }
      async function check(): Promise<void> {
        if (busy || done) return
        busy = true
        try {
          const entries = await isolated.cookies.get({ url: 'https://api.bilibili.com/x/web-interface/nav' })
          if (done || !entries.some(c => c.name === 'SESSDATA' && c.value)) return
          pending = true
          const cookie = entries.map(c => c.name + '=' + c.value).join('; ')
          const result = await probeLogin(cookie)
          if (done) return
          if (result.state !== 'in') return finish(false, 'B站未能确认登录，请检查网络后重新扫码')
          if (loadSettings().biliCookie !== previous) return finish(false, '登录期间账号已变更，请重试')
          saveSettings({ biliCookie: cookie, browserSync: false })
          finish(true, '已登录，浏览器同步已关闭')
        } catch {
          finish(false, '无法验证或保存登录状态，请重试')
        } finally {
          busy = false
        }
      }
      win.on('closed', () => finish(false, '已取消登录'))
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      function restrict(e: Electron.Event, legacyUrl: string): void {
        const url = (e as Electron.Event & {url?:string}).url || legacyUrl
        if (!URL.canParse(url)) return e.preventDefault()
        const dest = new URL(url)
        if (dest.protocol !== 'https:' || !dest.hostname.endsWith('.bilibili.com')) e.preventDefault()
      }
      win.webContents.on('will-navigate', restrict)
      win.webContents.on('will-redirect', restrict)
      win.webContents.on('render-process-gone', () => finish(false, '登录页面异常关闭'))
      void win.loadURL('https://passport.bilibili.com/login').catch(() => {
        if (!pending && !done && win.webContents.getURL() === '') finish(false, '无法打开 B站登录页')
      })
    })
  } finally {
    active = false
    if (!win.isDestroyed()) win.destroy()
    await isolated.clearStorageData().catch(() => undefined)
  }
}
