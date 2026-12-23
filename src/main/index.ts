import { cancelStudio, registerStudio } from './studio'
import { protocol, app, BrowserWindow, dialog, nativeTheme, session, shell } from 'electron'
import { cpSync, existsSync, mkdirSync, readdirSync, renameSync, rmdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { APP_DATA_DIR } from '@shared/constants'
import { safeExternalUrl } from '@shared/externalUrl'
import { bridge } from './bridge'
import { closeDb, initDb, recoverInterruptedJobs, stats } from './db'
import { abortRunningTasks, registerIpc } from './ipc'
import { loadSettings } from './settings'
import { closeAllSessions, installStreamHeaderBridge } from './media'
import { wireBridge } from './wire'

let mainWindow: BrowserWindow | null = null

/** 迁移完成标记：存在即说明旧目录已处理过，之后不再尝试 */
const MIGRATED_MARKER = '.migrated-from-legacy'

/**
 * 单实例锁。
 *
 * 两个实例同时启动会各自打开同一个 SQLite 库、各自跑一次旧目录迁移，
 * 还会抢占同一个 bridge 端口 —— 数据损坏和「端口被占用」都由此而来。
 * 第二个实例直接退出，把焦点还给已有窗口。
 */
const gotSingleInstanceLock = app.requestSingleInstanceLock()
if (!gotSingleInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    mainWindow.focus()
  })
}

function createWindow(): void {
  const theme = loadSettings().theme
  const dark = theme === 'dark' || (theme === 'system' && nativeTheme.shouldUseDarkColors)
  mainWindow = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 1120,
    minHeight: 700,
    show: false,
    autoHideMenuBar: true,
    // 与主题一致：浅色下不再闪一下深色，深色下也不再闪白
    backgroundColor: dark ? '#11151d' : '#f5f6f8',
    title: '字幕剪 SubClip',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false
    }
  })

  mainWindow.on('ready-to-show', () => {
    mainWindow?.show()
    // 启动自检：元数据在、正文文件缺失说明之前丢过数据，提醒用户重拉
    try {
      const s = stats()
      if (s.missingCues > 0) {
        mainWindow?.webContents.send('data:warning', {
          missing: s.missingCues,
          message: `检测到 ${s.missingCues} 条字幕正文缺失（早期版本把缓存放在了会被浏览器清空的目录）。相关视频重新拉取一次字幕即可恢复。`
        })
      }
    } catch {
      /* 自检失败不影响启动 */
    }
  })
  mainWindow.on('closed', () => {
    mainWindow = null
  })

  // Never forward file:, javascript:, or custom protocols to the OS handler.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    const safe = safeExternalUrl(url)
    if (safe) void shell.openExternal(safe)
    return { action: 'deny' }
  })

  // Renderer links must not replace our privileged application document.
  mainWindow.webContents.on('will-navigate', (event, legacyUrl) => {
    // Electron 36 exposes details.url; older signatures passed the URL separately.
    const target = (event as typeof event & { url?: string }).url ||
      (typeof legacyUrl === 'string' ? legacyUrl : '')
    if (target === mainWindow?.webContents.getURL()) return
    event.preventDefault()
    const safe = safeExternalUrl(target)
    if (safe) void shell.openExternal(safe)
  })

  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) {
    void mainWindow.loadURL(devUrl)
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

/** 把主进程事件转发给所有渲染窗口 */
function push(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(channel, payload)
  }
}

/** 老版本（更名前）的应用数据目录名 */
const LEGACY_USER_DATA = 'srt-clip-helper'
/** 更名前的业务数据子目录名 */
const LEGACY_APP_DATA = 'srt-tool-data'

/**
 * 更名迁移：把老版本的 userData 目录挪到新名字下。
 *
 * ## 为什么必须做
 *
 * Electron 的 `app.getPath('userData')` 由 `package.json` 的 `name` 决定。
 * 产品从 `srt-clip-helper` 改名为 `subclip` 后，userData 会指向一个**全新空目录** ——
 * 用户的素材库（数据库 762MB）、设置、已下载的 ffmpeg（100MB）与嵌入模型全都不见了。
 * 对用户来说这和「数据被删」没有区别。
 *
 * ## 为什么用 rename 而不是复制
 *
 * 老目录约 **1GB**（数据库 + ffmpeg + 模型）。复制既慢又占双份空间，
 * 而 rename 在同一分区上是**瞬时**的，语义上也正是「搬家」。
 *
 * ## 失败不阻断启动
 *
 * 迁移只是「尽力而为」：老目录不存在（首次安装 / 已经迁移过）、
 * 或跨分区 rename 失败（`EXDEV`）时都**不抛错**，让应用照常以新目录启动
 * —— 用户最多是重新导入一次素材，而不是打不开软件。
 */
function migrateLegacyUserData(): void {
  try {
    /**
     * 用**启动参数**判断用户是否显式指定了数据目录。
     *
     * 不能用「`userData` 目录是否存在」来判断：Electron 在 `whenReady` 之前
     * 就已经把 userData 目录建出来了，所以那个判断永远为真 ——
     * 第一版就是这么写的，结果迁移**从未执行**，应用以空库启动
     * （用户会以为素材库被清空了）。
     *
     * 只有用户/打包配置显式指定过才该跳过自动迁移。
     */
    const explicit = process.argv.some((a) => a.startsWith('--user-data-dir'))
    if (explicit) return

    const current = app.getPath('userData')
    const parent = dirname(current)
    const legacy = join(parent, LEGACY_USER_DATA)
    if (legacy === current) return
    // 老目录不存在 → 首次安装或已迁移过
    if (!existsSync(legacy)) return
    // 迁移只做一次：标记文件比「库有多大」可靠得多（小库 / WAL 库都可能只有几百 KB）
    if (existsSync(join(current, APP_DATA_DIR, MIGRATED_MARKER))) return

    /**
     * 注意：这里**绝不能**用「数据库文件大小」判断新目录是不是空壳。
     * 新目录里可能已经有用户后来导入的数据（哪怕只有几十条字幕、库不到 1MB），
     * 旧目录也可能因为老版本仍在运行而残留 —— 按大小判空再 rmSync 会把真实数据删掉。
     * 现在的规则是：目标已存在就永不删除，只有**空目录**才让位。
     */
    const moved: string[] = []
    for (const [from, to] of [
      [LEGACY_APP_DATA, APP_DATA_DIR],
      ['settings.json', 'settings.json'],
      ['bin', 'bin']
    ] as Array<[string, string]>) {
      const src = join(legacy, from)
      const dest = join(current, to)
      if (!existsSync(src)) continue
      if (existsSync(dest)) {
        // 只允许接管空目录；文件（settings.json / bin）一律保留现有版本
        if (!isDir(dest) || readdirSync(dest).length > 0) continue
        rmdirSync(dest)
      }
      try {
        renameSync(src, dest)
      } catch {
        // 跨分区（EXDEV）等情况下退化为复制
        cpSync(src, dest, { recursive: true })
      }
      moved.push(from)
    }
    // 无论是否真的搬了东西都写标记：旧目录残留时不能每次启动都重试并覆盖
    try {
      mkdirSync(join(current, APP_DATA_DIR), { recursive: true })
      writeFileSync(join(current, APP_DATA_DIR, MIGRATED_MARKER), new Date().toISOString())
    } catch {
      /* 标记写不进去不影响本次迁移结果 */
    }
    if (moved.length) {
      console.log(`[migrate] 已从 ${LEGACY_USER_DATA} 迁移：${moved.join('、')}`)
    }
  } catch (err) {
    // 迁移失败不影响使用：以新目录启动，用户重新导入即可
    console.error('[migrate] 迁移旧数据目录失败：', (err as Error).message)
  }
}

/** 该路径是否是目录（不存在 / 无权限都返回 false） */
function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

protocol.registerSchemesAsPrivileged([{ scheme: 'subclip-media', privileges: { standard:true, secure:true, stream:true, supportFetchAPI:true, corsEnabled:true } }])
app.whenReady().then(async () => {
  // 没拿到单实例锁时直接返回：此时 app 已在退出，别再初始化数据库/端口
  if (!gotSingleInstanceLock) return

  // 更名迁移：老版本的应用数据目录叫 srt-clip-helper，改名后会变成 subclip。
  // 必须在任何读写之前执行，否则会以空目录启动（用户会以为数据丢了）。
  migrateLegacyUserData()

  // 字幕缓存目录取自设置，便于用户自定义
  initDb(app.getPath('userData'), loadSettings().subtitleCacheDir)

  // 上次异常退出时被强杀的任务会永久停在「进行中」，启动时统一收敛
  try {
    recoverInterruptedJobs()
  } catch (err) {
    console.error('[db] 恢复中断任务失败：', (err as Error).message)
  }

  // 视频预览：给去往 CDN 的请求补 Referer / UA（<video> 自己不能设这些头）
  installStreamHeaderBridge(session.defaultSession)

  bridge.version = app.getVersion()
  wireBridge(push)

  const settings = loadSettings()
  /**
   * 这里**不再**无条件 saveSettings()。
   *
   * 以前为了把被纠正的缓存路径写回文件，每次启动都整份重写设置：
   * 一旦这次解密失败（换机器、DPAPI 异常），内存里是空的 Cookie / 令牌，
   * 一写回文件用户的登录态和已配对连接就被永久清掉了。
   * 路径修正在 loadSettings 内已经生效，没必要冒这个风险。
   */
  // 启动本地服务前先装上配对令牌（留空即不校验，只靠 Origin 白名单）
  bridge.configure({ token: settings.bridgeToken })
  bridge.start(settings.port)

  registerIpc(() => mainWindow)
  await registerStudio().catch(() => dialog.showErrorBox('剪辑台', '本地素材索引读取失败，剪辑台不可用。'))
  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
}).catch((err) => {
  // 启动期异常（数据库损坏、磁盘满、迁移失败）要有兜底：
  // 没有它时 unhandled rejection 会让主进程静默退出，用户只会看到「打不开」。
  try {
    dialog.showErrorBox(
      '字幕剪启动失败',
      `启动时遇到问题：${(err as Error)?.message ?? String(err)}\n\n` +
        '请先尝试重启应用；若反复出现，可备份数据目录后联系开发者。'
    )
  } catch {
    /* 弹不出来就安静退出，至少不再留下无提示的崩溃 */
  }
  app.quit()
})

app.on('window-all-closed', () => {
  bridge.stop()
  closeAllSessions()
  // macOS 关窗不退出应用，数据库要留着；真正退出由 before-quit 统一收尾
  if (process.platform !== 'darwin') app.quit()
})

let quitting = false
app.on('before-quit', (event) => {
  if (quitting) return
  quitting = true
  // 先阻止退出：给正在跑的 ffmpeg 一点时间响应 abort 并清掉半截文件
  event.preventDefault()
  cancelStudio()
  abortRunningTasks()
  bridge.stop()
  closeAllSessions()
  setTimeout(() => {
    closeDb()
    app.quit()
  }, 1500)
})

// 兜底：漏网的 unhandled rejection 记日志，而不是让主进程静默退出
// （切片进行中被意外杀掉，用户拿到的会是半截文件）。
process.on('unhandledRejection', (reason) => {
  console.error('[subclip] unhandledRejection:', reason)
})
