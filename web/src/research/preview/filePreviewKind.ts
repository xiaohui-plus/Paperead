export type PreviewKind = 'image' | 'svg' | 'raster' | 'pdf' | 'pptx' | 'docx' |
  'markdown' | 'csv' | 'sheet' | 'audio' | 'video' | 'code' | 'rich' | 'book' |
  'archive' | 'notebook' | 'download'

export const KIND_LABEL: Record<PreviewKind, string> = {
  image:'图片',svg:'矢量图',raster:'多页图片',pdf:'PDF',pptx:'演示文稿',docx:'Word',
  markdown:'Markdown',csv:'表格',sheet:'工作簿',audio:'音频',video:'视频',code:'文本',
  rich:'文档',book:'电子书',archive:'压缩包',notebook:'Jupyter Notebook',download:'文件',
}
export function detectKind(file:{name:string;mime?:string}):PreviewKind {
  const name=file.name.toLowerCase()
  const mime=(file.mime||'').toLowerCase().split(';')[0]
  // Extensions beat generic MIME registrations in Windows, especially the
  // ZIP-container Office and OpenDocument formats.
  if (/\.(tiff?|psd|heic|heif)$/.test(name)) return 'raster'
  if (/\.svg$/.test(name)||mime==='image/svg+xml') return 'svg'
  if (/\.pdf$/.test(name)||mime==='application/pdf') return 'pdf'
  if (/\.(pptx|pptm|ppsx|ppsm|potx|potm)$/.test(name)||mime==='application/vnd.openxmlformats-officedocument.presentationml.presentation') return 'pptx'
  if (/\.(docx|docm|dotx|dotm)$/.test(name)||mime==='application/vnd.openxmlformats-officedocument.wordprocessingml.document') return 'docx'
  if (/\.(html?|xhtml|rtf|odt|ott|odp|otp|eml)$/.test(name)) return 'rich'
  if (/\.(epub|fb2|mobi|xps|oxps|cbz)$/.test(name)) return 'book'
  if (/\.(zip|rar|7z|jar|apk|tar|tgz|tbz2|txz|tar\.gz|tar\.bz2|tar\.xz)$/.test(name)) return 'archive'
  if (/\.ipynb$/.test(name)) return 'notebook'
  if (/\.(md|mdx|markdown|mdown|mkd|rmd)$/.test(name)||mime==='text/markdown') return 'markdown'
  if (/\.(csv|tsv)$/.test(name)||mime==='text/csv'||mime==='text/tab-separated-values') return 'csv'
  if (/\.(xlsx|xls|xlsm|xlsb|ods|fods)$/.test(name)) return 'sheet'
  if (/\.(png|jpe?g|jfif|gif|webp|bmp|avif|ico)$/.test(name)||mime.startsWith('image/')) return 'image'
  if (/\.(mp3|wav|ogg|oga|opus|m4a|flac|aac|wma)$/.test(name)||mime.startsWith('audio/')) return 'audio'
  if (/\.(mp4|webm|mov|mkv|m4v|avi|wmv|mpeg|mpg|flv)$/.test(name)||mime.startsWith('video/')) return 'video'
  if (/\.(txt|text|nfo|json|jsonl|ndjson|json5|ya?ml|toml|xml|xsl|xslt|plist|css|scss|sass|less|jsx?|mjs|cjs|tsx?|mts|cts|vue|svelte|py|pyi|pyw|r|jl|m|c|h|cpp|cxx|hpp|cc|hxx|cs|go|rs|java|kt|kts|swift|php|rb|pl|lua|sh|bash|zsh|fish|ps1|psm1|bat|cmd|sql|log|bib|bibtex|ris|enw|nbib|tex|latex|cls|sty|cfg|ini|conf|config|properties|env|gitignore|lock|diff|patch|srt|vtt|ass|ssa|fasta|fa|fastq|fq|bed|gff3?|gtf|vcf|sam|pdb|cif)$/.test(name)
    || /^(readme|license|copying|makefile|dockerfile|gemfile|rakefile|\.gitignore|\.gitattributes|\.editorconfig|\.env)(\..*)?$/.test(name)
    || mime.startsWith('text/')||['application/json','application/xml','application/yaml','application/x-yaml'].includes(mime)) return 'code'
  return 'download'
}
