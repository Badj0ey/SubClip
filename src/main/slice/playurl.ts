/**
 * 获取 B 站 DASH 播放地址。
 *
 * 逻辑移植自 D:\subtitle2clip\bilibili-slice-downloader\js\bilibili.js：
 *   1. 先试免签名的 x/player/playurl
 *   2. 失败再用 WBI 签名的 x/player/wbi/playurl
 *   3. 在候选流里按画质挑选，同画质优先 avc1 编码（兼容性更好）
 */
import { getWbiKey, requestJson, signWbi, UA } from '../bilibili'

const API_PLAYURL = 'https://api.bilibili.com/x/player/playurl'
const API_PLAYURL_WBI = 'https://api.bilibili.com/x/player/wbi/playurl'

export { QUALITY_OPTIONS } from '@shared/constants'

export interface DashStream {
  /** 清晰度（视频）或音质代码（音频） */
  id: number
  url: string
  backupUrl: string
  codecs: string
  bandwidth: number
  /** 形如 `1234-5678` */
  indexRange: string
  initRange: string
}

export interface PlayInfo {
  video: DashStream[]
  audio: DashStream[]
  /** 视频总时长（秒） */
  duration: number
  /**
   * 实际挑中的视频流清晰度（B站 qn 值），没有视频流时为 0。
   *
   * 注意**不能**用接口返回的 `data.quality` 判断实际画质：实测（2026-11-09）
   * 匿名请求 qn=80 时 `data.quality` 照样回 64，而 `dash.video` 里只有
   * 480P/360P 两档。B 站按账号权限下发**流**，`quality` 字段只是「我以为给了」。
   */
  quality: number
  /** 调用方期望的清晰度，原样回传，便于比对是否被降级 */
  requested: number
  /** 稿件本身支持的最高清晰度（`accept_quality` 的最大值），接口没给时为 0 */
  available: number[]
  qualityCap: number
}

interface RawStream {
  id?: number
  baseUrl?: string
  base_url?: string
  backupUrl?: string[]
  backup_url?: string[]
  codecs?: string
  bandwidth?: number
  segment_base?: { index_range?: string; init_range?: string }
  segmentBase?: { index_range?: string; init_range?: string }
}

function toStream(raw: RawStream): DashStream | null {
  const url = raw.baseUrl || raw.base_url || ''
  const backup = (raw.backupUrl?.[0] ?? raw.backup_url?.[0] ?? '') as string
  const seg = raw.segment_base ?? raw.segmentBase ?? {}
  const indexRange = String(seg.index_range ?? '')
  if (!indexRange || !(url || backup)) return null
  return {
    id: Number(raw.id) || 0,
    url: url || backup,
    backupUrl: backup,
    codecs: String(raw.codecs ?? ''),
    bandwidth: Number(raw.bandwidth) || 0,
    indexRange,
    initRange: String(seg.init_range ?? '')
  }
}

/** 在候选里挑不超过 qn 的最高清晰度；同清晰度优先 avc1 */
function pickVideo(streams: DashStream[], qn: number): DashStream | null {
  if (!streams.length) return null
  const sorted = [...streams].sort((a, b) => b.id - a.id)
  const under = sorted.filter((s) => s.id <= qn)
  const candidates = under.length ? under : sorted
  const targetId = candidates[0].id
  const sameId = candidates.filter((s) => s.id === targetId)
  return sameId.find((s) => /avc1/i.test(s.codecs)) ?? sameId[0]
}

function pickAudio(streams: DashStream[]): DashStream | null {
  if (!streams.length) return null
  return [...streams].sort((a, b) => b.id - a.id)[0]
}

/**
 * 拉取某个分P 的 DASH 播放信息。
 * @param qn 期望画质（B站 qn 值），实际会降级到不超过它的最高档
 */
export async function getPlayInfo(
  bvid: string,
  cid: number,
  cookie: string,
  qn = 80
): Promise<PlayInfo> {
  const params: Record<string, string | number> = {
    bvid,
    cid,
    fnval: 4048,
    fnver: 0,
    fourk: 1,
    qn
  }

  let data: any = null
  try {
    data = await requestJson(API_PLAYURL, params, cookie, 2)
  } catch {
    /* 继续尝试 WBI 端点 */
  }

  const streams = (response: any): DashStream[] =>
    ((response?.data?.dash?.video ?? []) as RawStream[])
      .map(toStream).filter((s): s is DashStream => Boolean(s))
  const original = pickVideo(streams(data), qn)
  // 普通接口可能返回成功但只有低清流。登录后再核对一次 WBI，不丢弃可用的原响应。
  if (!original || (cookie && original.id < qn && original.id <= 32)) {
    try {
      const signed = signWbi(params, await getWbiKey(cookie))
      const alternate = await requestJson(API_PLAYURL_WBI, signed, cookie, 2)
      const candidate = pickVideo(streams(alternate), qn)
      if (candidate && (!original || (candidate.id > original.id && candidate.id <= qn))) {
        data = alternate
      }
    } catch (error) {
      if (!original) throw error
    }
  }

  const d = data?.data
  if (!d) throw new Error('获取播放地址失败（可能是会员专享 / 地区限制 / 未登录）')
  if (!d.dash) {
    throw new Error('该视频没有 DASH 流（可能是较老的 durl 格式），暂不支持本地切片')
  }

  const video = streams(data)
  const audio = ((d.dash.audio ?? []) as RawStream[])
    .map(toStream)
    .filter((s): s is DashStream => Boolean(s))

  if (!video.length) throw new Error('没有可用的视频流')

  const pickedVideo = pickVideo(video, qn)
  const pickedAudio = pickAudio(audio)

  // accept_quality 是「这个稿件本来有哪些档」，跟账号权限无关；
  // 用它就能区分「稿件就 480P」和「账号不够格」这两种降级。
  const accept = Array.isArray(d.accept_quality)
    ? (d.accept_quality as unknown[]).map(Number).filter((n) => Number.isFinite(n))
    : []

  return {
    video: pickedVideo ? [pickedVideo] : [],
    audio: pickedAudio ? [pickedAudio] : [],
    duration: Number(d.timelength || 0) / 1000,
    quality: pickedVideo?.id ?? 0,
    requested: qn,
    available: [...new Set(video.map(s => s.id))].sort((a, b) => b - a),
    qualityCap: accept.length ? Math.max(...accept) : 0
  }
}

export { UA }
