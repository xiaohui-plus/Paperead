# 安卓平板原文带标记 PDF 导出

阅读原文 PDF 时的「导出带标记 PDF」在 Android 有本地原 PDF 时才可用。选择保存到文件或分享副本，原 PDF 及文献库记录始终不变。

- 使用 MIT 的 pdf-lib 1.17.1（锁定 npm 官方 registry、integrity）直接读取 PDF，保留原文内容流、文字搜索/选中、页面旋转/CropBox、已有图像；在页面上叠加归一化矢量笔迹。六种手写笔共享应用的 Perfect Freehand 路径，原页荧光高亮、线型标注均导出。旧手写笔宽度使用 CSS px 到 PDF pt 的 0.75 换算。带中文字的备注为标准 PDF Text annotation，需在阅读器打开批注；数字签名会因新副本内容修改而失效，不修改原签名源文件。损坏/加密 PDF 不绕过校验。
- 用原文页码定位，不将译文/重排标注叠到原文；无原页坐标的标注保留在应用内，界面显示未包含数量。额外手写附页按原页前后/末尾原序插入，包含空白/横线/方格、笔迹及 PNG/JPEG/静态 WebP 图片（WebP 在本机浏览器按比例限尺寸转换成带透明度的 PNG，原图不变；动图需先转换成静态图）。附页/源 PDF 都是独立原始数据，导出以后仍可编辑。
- 原生桥仅接收随机会话 token 和 256 KiB 分块，不接收任意文件路径、URL 或输出 URI。最大源文件和输出文件均为 200 MB。系统 ACTION_CREATE_DOCUMENT 另存为不会覆盖已有文件（同名加编号）；分享由临时只读专用 FileProvider 暴露 cache/annotated-export 下本次文件，并由系统 chooser 选择接收方，不自动上传。临时分享缓存下一次导出时清理超过 24 小时的文件。
- 取消文件选择不写入文档；保存失败明确提示。分享返回仅表示已打开系统 chooser，并不表示接收者已收到。

参考： [pdf-lib](https://pdf-lib.js.org/docs/api/classes/pdfpage) 、 [Android Storage Access Framework](https://developer.android.com/training/data-storage/shared/documents-files)。开源许可见 THIRD_PARTY_NOTICES.md；原文在 web/public/licenses。

测试：node --test tests/annotated_pdf_export.test.cjs 生成 .tmp/annotated-pdf-fixture，随后 python scripts/test-annotated-pdf-render.py 验证原文搜索文本一致、裁剪/旋转、扫描页、附页画像和准确的渲染像素。实际浏览器回归使用独立 Edge + mock Android picker bridge；系统文件选择器和第三方接收应用仍需真机验证。

WebP 转换前验证 RIFF、VP8X 与 VP8/VP8L 的一致尺寸，最多 30 MP、边长 16384；输出最多 8 MP、边长 4096，保留透明度。错误时停止整个导出，不漏掉附页。
