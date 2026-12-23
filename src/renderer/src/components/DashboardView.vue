<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import type { DashboardFavorite, DashboardOverview } from '@shared/types'
import { useResourceStore } from '../stores/resource'
import { useSubtitleStore } from '../stores/subtitle'
import { useUiStore } from '../stores/ui'
import { useJobsStore } from '../stores/jobs'
import UiIcon from './UiIcon.vue'

const emit = defineEmits<{ (e: 'import'): void; (e: 'pull'): void }>()
const resource = useResourceStore()
const subtitle = useSubtitleStore()
const ui = useUiStore()
const jobs = useJobsStore()
const data = ref<DashboardOverview | null>(null)
const loading = ref(true)

const metrics = computed(() => [
  { label: '视频素材', value: data.value?.totalVideos ?? 0, icon: 'video' as const, hint: '已收录视频', view: 'library' as const },
  { label: '字幕文档', value: data.value?.totalDocs ?? 0, icon: 'file-text' as const, hint: '可检索字幕', view: 'search' as const },
  { label: '保存片段', value: data.value?.clipCount ?? 0, icon: 'scissors' as const, hint: '已保存的片段', view: 'clips' as const },
  { label: '待输出任务', value: jobs.pending.length, icon: 'queue' as const, hint: '等待导出的任务', view: 'clipjobs' as const }
])

async function refresh(): Promise<void> {
  loading.value = true
  try {
    const [overview] = await Promise.all([window.api.dashboardOverview(), jobs.load()])
    data.value = overview
  } catch (error) {
    ui.showToast(`首页数据加载失败：${error instanceof Error ? error.message : String(error)}`, 'error', 6000)
  } finally {
    loading.value = false
  }
}
onMounted(() => { void refresh() })

async function openVideo(videoId: number, docId: number | null): Promise<void> {
  ui.setView('library')
  const key = `video:${videoId}`
  resource.activeKey = key
  resource.expandTo(key)
  if (docId != null) await subtitle.open(docId)
  else ui.showToast('这个视频还没有字幕，可以从「拉取字幕」补齐', 'info', 4000)
}
function openCollection(id: number): void {
  ui.setView('library')
  resource.expandTo(`collection:${id}`)
}
async function openFavorite(item: DashboardFavorite): Promise<void> {
  ui.setView('library')
  resource.activeKey = item.key
  resource.expandTo(item.key)
  if (item.docId != null) await subtitle.open(item.docId)
}
function openClip(id: number): void {
  ui.focusClipId = id
  ui.setView('clips')
}
function fmt(ts: number): string {
  if (!ts) return '—'
  const date = new Date(ts)
  if (!Number.isFinite(date.getTime())) return '—'
  return date.toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' })
}
</script>

<template>
  <section class="dashboard" aria-label="工作台">
    <div class="dashboard-inner">
      <header class="start">
        <div><span class="eyebrow">SUBCLIP　 /　STUDIO</span><h1>工作台</h1></div>
        <button class="btn" :disabled="loading" @click="refresh"><UiIcon name="refresh" :size="16"/>刷新</button>
      </header>
      <div class="launch">
        <button class="launch-main" @click="ui.setView('studio')">
          <UiIcon name="video" :size="24"/><strong>打开剪辑台</strong>
          <small>本地视频 · 字幕轨道 · 封面制作</small>
          <span class="wave" aria-hidden="true"><i v-for="n in 40" :key="n" :style="{height:(12+70*Math.pow(Math.sin(n*.33),2)*Math.abs(Math.cos(n*1.7)))+'%'}"></i></span>
        </button>
        <button @click="emit('pull')"><UiIcon name="download" :size="23"/><strong>从 B 站拉取</strong><small>视频、合集或收藏夹</small></button>
        <button @click="emit('import')"><UiIcon name="upload" :size="23"/><strong>导入字幕</strong><small>SRT、VTT 或 TXT</small></button>
        <button @click="ui.setView('search')"><UiIcon name="search" :size="23"/><strong>检索台词</strong><small>跨视频查找并选段</small></button>
      </div>
      <div class="numbers">
        <button v-for="m in metrics" :key="m.label" @click="ui.setView(m.view)">
          <UiIcon :name="m.icon" :size="16"/>{{m.label}} <b>{{loading&&!data?'—':m.value}}</b>
        </button>
      </div>
      <div class="dash-grid">
        <section class="dash-card span2 recent">
          <header class="dash-card-head"><div><span class="section-kicker">RECENT MEDIA</span><h3>最近视频 <small>按字幕入库时间</small></h3></div><button class="text-link" type="button" @click="ui.setView('library')">查看素材库 <UiIcon name="arrow-right" :size="15" /></button></header>
          <div v-if="loading && !data" class="dash-loading">正在读取最近素材…</div>
          <div v-else-if="!data?.recentVideos.length" class="dash-empty"><UiIcon name="video" :size="25" /><strong>还没有视频素材</strong><span>导入一份字幕，或从 B 站拉取视频字幕即可开始。</span></div>
          <ul v-else class="video-list">
            <li v-for="(video, index) in data.recentVideos" :key="video.videoId" class="video-row">
              <span class="video-index">{{ String(index + 1).padStart(2, '0') }}</span>
              <button class="video-main" type="button" @click="openVideo(video.videoId, video.firstDocId)">
                <span class="video-title">{{ video.title }}</span>
                <span class="video-meta">{{ video.uploaderName }}<template v-if="video.collectionTitle"> · {{ video.collectionTitle }}</template> · {{ video.docCount }} 份字幕</span>
              </button>
              <span class="video-date">{{ fmt(video.createdAt) }}</span>
              <button class="video-open" type="button" :aria-label="`打开 ${video.title}`" @click="openVideo(video.videoId, video.firstDocId)"><UiIcon name="arrow-right" :size="16" /></button>
            </li>
          </ul>
        </section>

        <section class="dash-card">
          <header class="dash-card-head"><div><span class="section-kicker">COLLECTIONS</span><h3>最近合集</h3></div><UiIcon name="folder" :size="19" /></header>
          <div v-if="!data?.recentCollections.length" class="dash-empty compact"><UiIcon name="folder" :size="23" /><span>还没有合集。获取合集字幕后，会显示在这里。</span></div>
          <ul v-else class="mini-list">
            <li v-for="collection in data.recentCollections" :key="collection.collectionId">
              <button class="mini-main" type="button" @click="openCollection(collection.collectionId)"><span class="mini-icon"><UiIcon name="folder" :size="16" /></span><span class="mini-copy"><strong>{{ collection.title }}</strong><small>{{ collection.uploaderName }} · {{ collection.videoCount }} 个视频</small></span><UiIcon name="chevron-right" :size="16" /></button>
            </li>
          </ul>
        </section>

        <section class="dash-card">
          <header class="dash-card-head"><div><span class="section-kicker">SAVED MOMENTS</span><h3>我的收藏</h3></div><UiIcon name="star" :size="19" /></header>
          <div v-if="!data?.favoriteClips.length && !data?.favorites.length" class="dash-empty compact"><UiIcon name="star" :size="23" /><span>收藏喜欢的字幕和片段，随时回来继续创作。</span></div>
          <ul v-else class="mini-list">
            <li v-for="clip in data.favoriteClips" :key="`clip-${clip.id}`"><button class="mini-main" type="button" @click="openClip(clip.id)"><span class="mini-icon favorite"><UiIcon name="scissors" :size="16" /></span><span class="mini-copy"><strong>{{ clip.name }}</strong><small>片段 · P{{ clip.page }} · {{ Math.max(0, Math.round(clip.end - clip.start)) }} 秒</small></span><UiIcon name="chevron-right" :size="16" /></button></li>
            <li v-for="favorite in data.favorites" :key="favorite.key"><button class="mini-main" type="button" @click="openFavorite(favorite)"><span class="mini-icon favorite"><UiIcon name="star" :size="16" /></span><span class="mini-copy"><strong>{{ favorite.label }}</strong><small>{{ favorite.type === 'doc' ? '字幕' : favorite.type === 'video' ? '视频' : favorite.type === 'collection' ? '合集' : 'UP主' }}</small></span><UiIcon name="chevron-right" :size="16" /></button></li>
          </ul>
        </section>
      </div>

    </div>
  </section>
</template>

<style scoped>
.dashboard{flex:1;min-width:0;overflow:auto}
.dashboard-inner{max-width:1280px;margin:auto;padding:clamp(22px,3vw,46px) clamp(24px,4vw,64px) 56px}
.start,.dash-card-head,.video-row,.mini-main,.text-link,.video-open,.numbers,.numbers button,.mini-icon{display:flex;align-items:center;gap:12px}
.start,.dash-card-head{justify-content:space-between}
h1,h3,ul{margin:0;padding:0}h1{font-size:30px;letter-spacing:-.04em;margin:5px 0 0}
h3{font-size:16px}h3 small{font-weight:400;margin-left:10px;color:var(--text-dim)}
.section-kicker{display:none}
button:not(.btn){background:transparent;border:0;color:inherit;cursor:pointer;text-align:left}
.launch,.dash-grid{display:grid;gap:16px}
.launch{grid-template-columns:1.5fr repeat(3,1fr);margin-top:22px}
.launch button,.dash-card{border-radius:18px;border:1px solid var(--border);background:var(--panel);box-shadow:var(--shadow-sm)}
.launch button{padding:22px;display:flex;align-items:flex-start;flex-direction:column;position:relative;overflow:hidden;transition:transform .18s,border-color .18s}
.launch button:hover{transform:translateY(-3px);border-color:var(--accent)}
.launch button svg{color:var(--accent)}.launch button strong{font-size:17px;margin:26px 0 5px}
.launch small,.video-meta,.mini-copy small,.video-date,.video-index{font-size:12px;color:var(--text-dim)}
.launch .launch-main{background:linear-gradient(115deg,#166260,#106e70 65%,#177e7a);color:white;border-color:#328b86}
.launch-main small,.launch-main svg{color:#cef8ec!important}
.wave{position:absolute;right:-16px;top:0;height:94px;display:flex;align-items:center;gap:4px;mask-image:linear-gradient(90deg,transparent,#000)}
.wave i{width:3px;background:#83ffdf90;border-radius:3px}
.numbers{margin:18px 0 26px;justify-content:space-between;gap:0}
.numbers button{padding:6px 16px;gap:8px;color:var(--text-dim);font-size:13px}.numbers b{color:var(--text);font-variant-numeric:tabular-nums}
.dash-grid{grid-template-columns:minmax(0,1.4fr) minmax(0,1fr);align-items:start}
.recent{grid-row:span 2}.dash-card{min-width:0;padding:20px}
.dash-card-head{margin-bottom:12px;min-height:30px}
.dash-card-head>svg,.text-link,.video-open,.numbers button:hover{color:var(--accent)}
.text-link{gap:4px;font-size:13px}
ul{list-style:none}.mini-main,.video-row{width:100%;padding:12px 8px;border-radius:11px}
.video-row:hover,.mini-main:hover{background:var(--row-hover)}
.video-main,.mini-copy{flex:1;min-width:0}
.video-title,.video-meta,.mini-copy>*{display:block;text-overflow:ellipsis;white-space:nowrap;overflow:hidden}
.video-title,.mini-copy strong{font-size:14px;font-weight:600;margin-bottom:5px}
.mini-icon{background:var(--accent-soft);color:var(--accent);padding:10px;border-radius:11px}
.favorite{background:var(--warn-soft);color:var(--warn)}
.dash-empty,.dash-loading{display:grid;justify-items:center;text-align:center;gap:10px;padding:32px 12px;color:var(--text-dim);font-size:13px;line-height:1.7}
.recent .dash-empty{padding-block:90px}.dash-empty strong{color:var(--text);font-size:15px}
@media(max-width:1150px){.dashboard-inner{padding:22px}.launch button{padding:18px}.video-date{display:none}}
</style>
