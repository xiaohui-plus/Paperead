import type { ComponentType } from 'react'
import {
  BookOpen,
  BookOpenText,
  Brain,
  Coffee,
  Compass,
  Cpu,
  FileSearch,
  FileText,
  Flower2,
  FolderPlus,
  Globe,
  Hand,
  Heart,
  Languages,
  LayoutTemplate,
  Lightbulb,
  MessageSquareText,
  Mic,
  AudioLines,
  Network,
  PanelLeftClose,
  PanelLeftOpen,
  Paperclip,
  Pin,
  PinOff,
  Settings2,
  Star,
  Tag,
  Wrench,
  ZoomIn,
  ZoomOut,
  Aperture,
  Bot,
  BrainCircuit,
  CalendarDays,
  Camera,
  CircleArrowUp,
  CodeXml,
  Cuboid,
  Hash,
  Images,
  Inbox,
  Layers,
  Loader2,
  Microscope,
  ShieldCheck,
  Sigma,
  Target,
} from 'lucide-react'
import type { LucideProps } from 'lucide-react'
import brandIcon from '../assets/brand-icon.svg'

export function BrandMark() {
  return <img className="brand-mark" src={brandIcon} alt="Paperead" />
}

export function IconFolder() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
    </svg>
  )
}

export function IconFolderPapers() {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path
        d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"
        fill="currentColor"
        fillOpacity=".14"
      />
      <path d="M8 4.5h5l2 2" opacity=".55" />
      <path d="M9 10h6M9 13h4" opacity=".8" />
    </svg>
  )
}

export function IconChevron() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
      <path d="m9 6 6 6-6 6" />
    </svg>
  )
}

export function IconMinus() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M5 12h14" />
    </svg>
  )
}

export function IconPlus() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M12 5v14M5 12h14" />
    </svg>
  )
}

export function IconDownload() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
      <path d="M12 3v12m0 0 4-4m-4 4-4-4M4 21h16" />
    </svg>
  )
}

export function IconCopy() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <rect x="9" y="9" width="12" height="12" rx="2" />
      <path d="M5 15V5a2 2 0 0 1 2-2h10" />
    </svg>
  )
}

export function IconRefresh() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M20 11a8 8 0 1 0-2.3 5.7" />
      <path d="M20 4v7h-7" />
    </svg>
  )
}

export function IconEdit() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
    </svg>
  )
}

export function IconTrash() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" />
      <path d="M10 11v5M14 11v5" />
    </svg>
  )
}

export function IconScissors() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <circle cx="6" cy="6" r="2.5" />
      <circle cx="6" cy="18" r="2.5" />
      <path d="M8 8l12 10M20 6 8 16" />
    </svg>
  )
}

export function IconClipboard() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <rect x="5" y="4" width="14" height="17" rx="2" />
      <path d="M9 4V2h6v2M9 10h6M9 14h6" />
    </svg>
  )
}

export function IconCheck() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4">
      <path d="m4 12 5 5L20 6" />
    </svg>
  )
}

export function IconClose() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M6 6l12 12M18 6L6 18" />
    </svg>
  )
}

export function IconSettings() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-1.8-.3 1.6 1.6 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.6 1.6 0 0 0-1-1.5 1.6 1.6 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.6 1.6 0 0 0 .3-1.8 1.6 1.6 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.6 1.6 0 0 0 1.5-1 1.6 1.6 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.6 1.6 0 0 0 1.8.3H9a1.6 1.6 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.6 1.6 0 0 0 1 1.5 1.6 1.6 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0-.3 1.8V9a1.6 1.6 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.6 1.6 0 0 0-1.5 1Z" />
    </svg>
  )
}

export function IconBack() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M15 5l-7 7 7 7" />
    </svg>
  )
}

/** 撤销：逆时针回退箭头（参考 Word / 笔记软件撤销） */
export function IconUndo() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
      <path d="M9 14 4 9l5-5" />
      <path d="M4 9h10a6 6 0 0 1 0 12h-3" />
    </svg>
  )
}

export function IconUpload() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M12 16V4m0 0L7 9m5-5 5 5" />
      <path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
    </svg>
  )
}

export function IconGrid() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
      <rect x="3" y="3" width="7" height="7" rx="1" />
      <rect x="14" y="3" width="7" height="7" rx="1" />
      <rect x="3" y="14" width="7" height="7" rx="1" />
      <rect x="14" y="14" width="7" height="7" rx="1" />
    </svg>
  )
}

export function IconRows() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
      <rect x="3" y="4" width="18" height="5" rx="1" />
      <rect x="3" y="15" width="18" height="5" rx="1" />
    </svg>
  )
}

export function IconPrint() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
      <path d="M7 8V4h10v4M7 18H5a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-2" />
      <rect x="7" y="14" width="10" height="6" rx="1" />
    </svg>
  )
}


export function IconChat() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
      <path d="M21 12a8 8 0 0 1-8 8H7l-4 3v-7a8 8 0 0 1 8-8h2a8 8 0 0 1 8 4Z" />
    </svg>
  )
}

export function IconList() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
      <path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" />
    </svg>
  )
}

export function IconKey() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
      <path d="M12 3l2.6 5.6 6.1.8-4.5 4.2 1.2 6.1L12 16.8 6.6 19.7l1.2-6.1L3.3 9.4l6.1-.8L12 3Z" />
    </svg>
  )
}

export function IconImage() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <circle cx="8.5" cy="9.5" r="1.5" />
      <path d="m3 16 5-4 4 3 3-2 6 5" />
    </svg>
  )
}

export function IconSend() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M12 19V5m0 0-6 6m6-6 6 6" />
    </svg>
  )
}

export function IconStop() {
  return (
    <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor">
      <rect x="6" y="6" width="12" height="12" rx="2" />
    </svg>
  )
}

export function IconSearch() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </svg>
  )
}

export function IconExpand() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
      <path d="M9 4H4v5M15 4h5v5M15 20h5v-5M9 20H4v-5" />
    </svg>
  )
}

export function IconCollapse() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
      <path d="M4 9h5V4M20 9h-5V4M20 15h-5v5M4 15h5v5" />
    </svg>
  )
}

export function IconPdf() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
      <path d="M13 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9l-6-6Z" />
      <path d="M13 3v6h6" />
      <path d="M9 14h6M9 17h4" />
    </svg>
  )
}

export function IconComment() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
      <path d="M21 11.5a8 8 0 0 1-8 8H7l-4 3V11.5a8 8 0 0 1 8-8h2a8 8 0 0 1 8 8Z" />
      <path d="M8 11h8M8 15h5" />
    </svg>
  )
}

export function IconHighlighter() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
      <path d="m9 11-6 6v3h9l3-3" />
      <path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4" />
    </svg>
  )
}

/** 阅读：PDF 右键工具条里的下划线批注 */
export function IconUnderline() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
      <path d="M7 4v7a5 5 0 0 0 10 0V4" />
      <path d="M5 20h14" />
    </svg>
  )
}

/** 阅读：PDF 右键工具条里的波浪线批注 */
export function IconWavy() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
      <path d="M3 15c2.4-5.2 4.8-5.2 7.2 0s4.8 5.2 7.2 0" />
      <path d="M3 8h18" opacity=".4" />
    </svg>
  )
}

/** 浏览 / 选择：普通文本选择与浏览模式 */
export function IconCursor() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
      <path d="m4 3 7 18 2.4-7.2L21 11 4 3Z" />
    </svg>
  )
}

/** 矩形选中：拖出矩形区域 */
export function IconRect() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeDasharray="3 2.4">
      <rect x="4" y="5" width="16" height="14" rx="1" />
    </svg>
  )
}

/** 高亮：文字底色高亮 */
export function IconHighlightText() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
      <path d="M5 7h14M5 12h14M5 17h9" />
      <path d="M18 15.6 21 18l-3 2.4" opacity=".55" />
    </svg>
  )
}

/** 激光笔：临时指示轨迹 */
export function IconLaser() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
      <path d="m4 20 6-6" />
      <path d="M13.5 3.5 21 11l-4.2 1.4a3 3 0 0 0-1.9 1.9L13.5 18.5 6 11l3.6-1.6a3 3 0 0 0 1.9-1.9Z" opacity=".55" />
      <circle cx="10.5" cy="10.5" r="1.2" fill="currentColor" stroke="none" />
    </svg>
  )
}

/** 手写笔：自由勾画 */
export function IconPen() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
      <path d="M14.5 4.5 19.5 9.5 8 21H3v-5Z" />
      <path d="m13 6 5 5" />
    </svg>
  )
}

/** 橡皮：擦掉荧光笔/手写笔迹 */
export function IconEraser() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round">
      <path d="m15.5 3.5 5 5a1.6 1.6 0 0 1 0 2.3l-8 8H7.4l-3.9-3.9a1.6 1.6 0 0 1 0-2.3l9.7-9.1a1.6 1.6 0 0 1 2.3 0Z" />
      <path d="m9 9 6.5 6.5" />
      <path d="M7.5 20.5H21" opacity=".55" />
    </svg>
  )
}

export function IconAutoHighlight() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
      <path d="m9 11-6 6v3h9l3-3" />
      <path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4" />
    </svg>
  )
}

export function IconTranslate() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
      <path d="m5 8 6 6" />
      <path d="m4 14 6-6 2-3" />
      <path d="M2 5h12" />
      <path d="M7 2h1" />
      <path d="m22 22-5-10-5 10" />
      <path d="M14 18h6" />
    </svg>
  )
}

export function IconExternalLink() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
      <path d="M15 3h6v6" />
      <path d="M10 14 21 3" />
      <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
    </svg>
  )
}

export function IconBook() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
      <path d="M4 4.5A2.5 2.5 0 0 1 6.5 2H20v18H6.5A2.5 2.5 0 0 0 4 22V4.5Z" />
      <path d="M8 7h8M8 11h8" />
    </svg>
  )
}
export function IconChevronDown() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
      <path d="m6 9 6 6 6-6" />
    </svg>
  )
}

export function IconShield() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
      <path d="M12 3 5 6v5c0 4.5 3 8.2 7 10 4-1.8 7-5.5 7-10V6l-7-3Z" />
      <path d="m9 12 2 2 4-4" />
    </svg>
  )
}

export function IconAt() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
      <circle cx="12" cy="12" r="4" />
      <path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8" />
    </svg>
  )
}

export function IconSlash() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
      <path d="M15 3 9 21" />
    </svg>
  )
}

export function IconArrowUp() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1">
      <path d="M12 19V5" />
      <path d="m6 11 6-6 6 6" />
    </svg>
  )
}
export function IconSidebar() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M9 4v16" />
    </svg>
  )
}
export function IconFeedback() {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z" />
      <path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" />
      <path d="M12 17h.01" />
    </svg>
  )
}
// ── 专业图标（Lucide，ISC 许可的真实 SVG 图标集） ─────────
// 统一 15px、1.8 描边，跟随 currentColor；容器 CSS 仍可覆盖尺寸。
function lucideIcon(Component: ComponentType<LucideProps>) {
  return function Glyph(props: LucideProps = {}) {
    return <Component size={15} strokeWidth={1.8} {...props} />
  }
}

/** 研究：探索与研究方向 */
export const IconCompass = lucideIcon(Compass)
/** 新建文件夹 */
export const IconFolderPlus = lucideIcon(FolderPlus)
/** 模板 */
export const IconLayoutTemplate = lucideIcon(LayoutTemplate)
/** 导读：打开一本书 */
export const IconBookOpen = lucideIcon(BookOpen)
/** 阅读助手：打开的书本 */
export const IconBookOpenText = lucideIcon(BookOpenText)
/** 快速开始：灵感/提示 */
export const IconLightbulb = lucideIcon(Lightbulb)
/** 模型设置 */
export const IconSettings2 = lucideIcon(Settings2)
/** 侧栏：新版本已下载，可直接安装 */
export const IconUpdate = lucideIcon(CircleArrowUp)
/** 全文翻译：进入双栏对照 */
export const IconTranslateAll = lucideIcon(Languages)
/** 需要配置模型 */
export const IconCpu = lucideIcon(Cpu)
/** 脉络：关系网络 */
export const IconNetwork = lucideIcon(Network)
/** 思考过程 */
export const IconBrain = lucideIcon(Brain)
/** 工具调用 */
export const IconWrench = lucideIcon(Wrench)
/** 查找全文 */
export const IconFileSearch = lucideIcon(FileSearch)
/** 文档产物 */
export const IconFileText = lucideIcon(FileText)
/** 打赏：心意 */
export const IconReward = lucideIcon(Heart)
/** 打赏：送一朵小花 */
export const IconFlower = lucideIcon(Flower2)
/** 打赏：请喝咖啡 */
export const IconCoffee = lucideIcon(Coffee)
/** 打赏：给仓库一颗星 */
export const IconStar = lucideIcon(Star)
/** 问答消息框：上传附件 */
export const IconPaperclip = lucideIcon(Paperclip)
/** 问答消息框：联网检索 */
export const IconGlobe = lucideIcon(Globe)
/** 问答消息框：语音输入 */
export const IconMic = lucideIcon(Mic)
/** 问答消息框：正在聆听 */
export const IconAudioLines = lucideIcon(AudioLines)
/** 划词翻译卡片：固定在原位置（随 PDF 内容滚动） */
export const IconPin = lucideIcon(Pin)
/** 划词翻译卡片：取消固定 */
export const IconPinOff = lucideIcon(PinOff)
/** 阅读：PDF 审阅模式（页面右侧批注） */
export const IconReview = lucideIcon(MessageSquareText)
/** 阅读：PDF 手型工具（拖动平移画布） */
export const IconHand = lucideIcon(Hand)
/** 阅读页侧栏：收起面板（参考 PDF 阅读器左上角图标） */
export const IconPanelLeftClose = lucideIcon(PanelLeftClose)
/** 阅读页侧栏：展开面板 */
export const IconPanelLeftOpen = lucideIcon(PanelLeftOpen)
/** 阅读页缩放：放大（放大镜 +） */
export const IconZoomIn = lucideIcon(ZoomIn)
/** 阅读页缩放：缩小（放大镜 −） */
export const IconZoomOut = lucideIcon(ZoomOut)

export function IconPlug() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
    >
      <path d="M9 3v6M15 3v6M7 9h10v3a5 5 0 0 1-10 0V9Z" />
      <path d="M12 17v4" />
    </svg>
  )
}


type ThemedIconProps = LucideProps

function themed(
  Icon: ComponentType<LucideProps>,
  defaults: LucideProps = {},
) {
  return function ThemedIcon({ size = 14, ...props }: ThemedIconProps) {
    return <Icon size={size} strokeWidth={1.8} {...defaults} {...props} />
  }
}

export const IconCamera = themed(Camera)
export const IconAperture = themed(Aperture)
export const IconBrainCircuit = themed(BrainCircuit)
export const IconLanguages = themed(Languages)
export const IconBot = themed(Bot)
export const IconImages = themed(Images)
export const IconCuboid = themed(Cuboid)
export const IconShieldCheck = themed(ShieldCheck)
export const IconTarget = themed(Target)
export const IconSigma = themed(Sigma)
export const IconMicroscope = themed(Microscope)
export const IconCalendarDays = themed(CalendarDays)
export const IconLayers = themed(Layers)
export const IconHash = themed(Hash)
export const IconInbox = themed(Inbox)
export const IconLoader = themed(Loader2)
/** 笔记元信息：代码仓库 */
export const IconCode = themed(CodeXml)
/** 笔记元信息：关键词 */
export const IconTag = themed(Tag)

/** 卡片更多操作 */
export function IconMore() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <circle cx="5" cy="12" r="1.7" />
      <circle cx="12" cy="12" r="1.7" />
      <circle cx="19" cy="12" r="1.7" />
    </svg>
  )
}
