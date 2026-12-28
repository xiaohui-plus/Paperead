# Zotero cloud library: independent view and explicitly selected transfer

## Account and storage boundaries

The desktop keeps the existing Zotero OAuth 1.0a (when configured) or a user-created API Key. The authorized username is stored and shown after login. Android/iOS do not need a connected computer: a dedicated personal-library Zotero API Key is verified with the official API, then encrypted locally in IndexedDB with a non-exportable local WebCrypto key. It is not sent to Paperead relay or a PC; the mobile application does not embed an OAuth consumer secret or claim an unsupported OAuth flow. Read-only keys can browse and download; uploads require verified personal-library write access. Disconnect removes the local credential only, retains all downloaded and remote files, and does not revoke the external provider's key. To revoke the key, use the user's Zotero key-management page.

API: https://www.zotero.org/support/dev/web_api/v3/basics ; upload protocol: https://www.zotero.org/support/dev/web_api/v3/file_upload ; OAuth: https://www.zotero.org/support/dev/web_api/v3/oauth .

Cloud preview/download supports synced Zotero File Storage PDFs only (no linked files or WebDAV-only originals). Native request paths are enumerated, fixed to api.zotero.org HTTPS; the API Key is in a header only. A redirect can only reach the known Zotero file-storage AWS bucket over HTTPS; the signed storage request contains no Zotero API header or other credentials and does not follow further redirects. Bounds: 25 MiB native, 64 MiB desktop, PDF signature and final EOF validated. Unknown/ unavailable attachments are displayed honestly; the browser does not fetch them until preview/download is explicitly requested.

## Application UI

The shared responsive Zotero page uses existing zotero.png, displays connected account and conditional navigation entry, supports nested collections, search, paginated list/grid, PDF preview and explicit local save. The mobile route can connect independently; the desktop connection screen retains a separate compatibility entry for the local Zotero connector. Initial cloud selections and local upload selections are empty. The cloud browser lists a single requested metadata page and fetches only an explicitly selected item's child attachment and PDF; it does not enumerate all remote items, auto-download all PDFs, or auto-upload the local library.

The desktop upload endpoint validates nonempty selected IDs and personal-library write permission, creates only the chosen document/attachment in the explicitly viewed collection (if selected), and does not call the legacy whole-library synchronizer, modify unrelated collections or pull remote PDFs. Existing other-account or legacy links are never overwritten. Native upload creates a chosen top-level PDF attachment under the verified personal library and uses Zotero's MD5 file authorization, signed storage POST and registration. MD5 is only the provider-required checksum, not encryption. Partial empty attachments are remembered for explicit resume; an existing nonempty different file is never overwritten. Both modes select local original PDF bytes, not annotations/model keys. The old manual compatibility operations are not used by the cloud page.

## Verification

31 Python tests passed (existing Zotero OAuth and Agent tests, new real local-store synthetic API tests for directory/page filtering, exact selected download/ upload, no unrelated remote writes/downloads, read-only and different-scope protection, official storage URL allowlist). Node MD5 vectors match Node crypto across padding/block boundaries; full frontend TypeScript compilation passed. First isolated desktop Edge run verified account, directory/search, list/grid, rendered PDF, explicit selected download and upload, using fake Zotero and actual local library store. Mobile native API command is code-only pending Android/iOS toolchain compile and physical device test. The separate browser fixture exercises the native request adapter with mock invoke; this is not a real Zotero account or Rust runtime test. No production service, credentials or private user documents were accessed.

## 文献详情

点击 Zotero 条目仅查询该单条的书目信息和附件元数据，不读取 PDF 文件字节。桌面/宽平板右侧保留文献列表与可滚动信息栏，手机显示底部详情。预览与保存为显式按钮；多附件列出真实文件名称和状态，当前预览/保存针对首个可读取的 PDF，不把本地链接与 WebDAV 文件误标为可读。批量勾选模式与当前详情焦点独立。没有元数据的字段不显示，DOI 与 URL 仅作文本展示。
