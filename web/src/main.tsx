import { startSyncV2 } from './lib/syncV2'
import React, { lazy, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { AndroidShareInbox } from './components/AndroidShareInbox'
import { supportedAndroidShare } from './lib/androidShare'
import { DependencyGate } from './components/DependencyGate'
import { ErrorBoundary } from './components/ErrorBoundary'
import { StorageRelocationWatcher } from './components/StorageRelocationWatcher'
import 'katex/dist/katex.min.css'
import './styles.css'
import './research/research.css'
import './reader-toolbar.css'
import './reader-control-dock.css'
import './mobile-edition.css'
import './mobile-library-compact.css'
import { migrateLegacyStorage } from './lib/storage'
import { syncVisionConfig } from './lib/settings'
import { syncResearchModel } from './lib/researchModel'
import { syncScholarConfig } from './lib/scholarConfig'
import { autoCheckUpdate, isAndroidApp, isDesktopApp } from './lib/update'
import { startUpdateCenter } from './lib/updateCenter'
import { hasMobileServer, installMobileFetch, isMobileShell, isNativeMobileShell } from './lib/mobile'
import {
  pullModelSettings,
  restoreAppSettings,
  restoreModelSettings,
  startAppSettingsBackup,
} from './lib/settingsSync'
import { applyReaderFonts, applyReadingFonts } from './lib/readingPrefs'

const TourRoot = lazy(() =>
  import('./tour/TourRoot').then((module) => ({ default: module.TourRoot })),
)

// 安装包已内置浏览器扩展；首次启动时把「选浏览器 → 打开扩展页」做成向导。
const ExtensionOnboarding = lazy(() =>
  import('./components/ExtensionOnboarding').then((module) => ({
    default: module.ExtensionOnboarding,
  })),
)

const mobile = isMobileShell()
if (mobile) {
  // Android 采用 edge-to-edge，给状态栏留出安全区
  document.documentElement.classList.add('mobile-shell')
}
// 安卓壳把相对 /api 请求转到用户配置的服务器，并附带访问口令
installMobileFetch()

if (isNativeMobileShell() && hasMobileServer()) {
  // 连上电脑后自动同步模型配置；有变化就刷新一次，让组件读到新的服务商/密钥
  void pullModelSettings().then((changed) => {
    if (changed) window.location.reload()
  })
}

migrateLegacyStorage()
applyReadingFonts()
applyReaderFonts()

async function boot() {
  await Promise.all([
    !mobile ? restoreAppSettings() : Promise.resolve(),
    !isNativeMobileShell() ? restoreModelSettings() : Promise.resolve(),
  ])
  if (!mobile) startAppSettingsBackup()
  applyReadingFonts()
  applyReaderFonts()
  const startBackground = () => {
    if (!isNativeMobileShell() || hasMobileServer()) {
      // 解析阶段识别公式需要识图模型配置；启动时先同步一次，避免要先打开设置页
      void syncVisionConfig()
      // 文献检索（Semantic Scholar / CORE）的 API Key 存在浏览器里，启动时同步给服务
      void syncScholarConfig()
    }
    if (!mobile) {
      // 研究 agent 通过本地代理调用模型，启动时把当前选择同步过去
      void syncResearchModel()
    }
    if (!mobile || isAndroidApp()) {
      // 每天自动检查一次新版本；桌面走 latest.json，安卓走原生 android.json
      void autoCheckUpdate()
    }
    // 桌面壳在后台下载新版本，这里接住它的状态，供侧栏更新入口使用
    startUpdateCenter()
    void startSyncV2()
  }
  // On desktop, allow React's initial paint before starting optional network work.
  if (mobile) startBackground()

  createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <ErrorBoundary title="应用渲染失败" hint="刷新页面可以恢复；如果反复出现，请把这段错误信息反馈给我们。">
        {/* 首次启动先补齐运行依赖，四项就绪后才挂载主界面；之后有安装记录直接进入。 */}
        <DependencyGate enabled={!mobile}>
          <App />
          {supportedAndroidShare() && <AndroidShareInbox />}
          {!mobile && <StorageRelocationWatcher />}
          {!mobile && isDesktopApp() && (
            <Suspense fallback={null}>
              <TourRoot />
            </Suspense>
          )}
          {!mobile && isDesktopApp() && (
            <Suspense fallback={null}>
              <ExtensionOnboarding />
            </Suspense>
          )}
        </DependencyGate>
      </ErrorBoundary>
    </React.StrictMode>,
  )
  if (!mobile) {
    window.setTimeout(startBackground, 800)
  }
}

void boot()

// 滚动时给容器短暂加 is-scrolling，让全局滚动条只在滑动期间出现
const scrollTimers = new WeakMap<Element, number>()
document.addEventListener(
  'scroll',
  (event) => {
    const target = event.target
    const element =
      target === document
        ? document.documentElement
        : target instanceof Element
          ? target
          : null
    if (!element) return
    element.classList.add('is-scrolling')
    const timer = scrollTimers.get(element)
    if (timer) window.clearTimeout(timer)
    scrollTimers.set(
      element,
      window.setTimeout(() => {
        element.classList.remove('is-scrolling')
        scrollTimers.delete(element)
      }, 900),
    )
  },
  true,
)
