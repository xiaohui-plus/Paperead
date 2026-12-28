package com.paperead.desktop

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Process
import android.provider.OpenableColumns
import android.util.Base64
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.io.RandomAccessFile
import java.security.MessageDigest
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/** The only input boundary is Android's granted content URI. No path, URL or
 * persisted provider permission is accepted from either the Intent or WebView. */
internal object SharedPdfInbox {
    private const val MAX_BYTES = 200L * 1024 * 1024
    private const val MAX_PENDING_BYTES = 256L * 1024 * 1024
    private const val MAX_FILES = 8
    private const val MAX_CHUNK = 256 * 1024
    private const val TTL = 24L * 60 * 60 * 1000
    private val digestPattern = Regex("^[a-f0-9]{64}$")
    private val lock = Any()
    private val staging = AtomicInteger(0)
    private val errors = AtomicInteger(0)
    private val executor = ThreadPoolExecutor(1, 1, 0L, TimeUnit.MILLISECONDS, ArrayBlockingQueue<Runnable>(2))

    private fun directory(context: Context): File = File(context.cacheDir, "shared-pdf-inbox-v1").apply {
        if (!isDirectory && !mkdirs()) throw IOException("无法准备导入缓存")
    }
    private fun metadata(dir: File, id: String) = File(dir, "$id.json")
    private fun pdf(dir: File, id: String) = File(dir, "$id.pdf")
    private fun validId(value: String) = digestPattern.matches(value)
    private fun purge(dir: File) {
        val expired = System.currentTimeMillis() - TTL
        dir.listFiles()?.forEach { file ->
            if (file.lastModified() < expired) file.delete()
        }
    }
    private fun entries(dir: File): List<JSONObject> =
        dir.listFiles { f -> f.extension == "json" && validId(f.nameWithoutExtension) }
            ?.mapNotNull { f ->
                runCatching {
                    val id = f.nameWithoutExtension
                    val record = JSONObject(f.readText())
                    val data = pdf(dir, id)
                    if (record.getString("id") != id || !data.isFile || data.length() != record.getLong("size")) {
                        f.delete(); data.delete(); null
                    } else record
                }.getOrNull()
            }?.sortedBy { it.optLong("created") } ?: emptyList()

    @Suppress("DEPRECATION")
    internal fun collect(intent: Intent): List<Uri> {
        // Extras can contain malformed parcelables. Never forward arbitrary objects.
        if (intent.action !in setOf(Intent.ACTION_VIEW, Intent.ACTION_SEND, Intent.ACTION_SEND_MULTIPLE)) return emptyList()
        val uris = LinkedHashSet<Uri>()
        if (intent.action == Intent.ACTION_VIEW) intent.data?.let { uris.add(it) }
        if (intent.action == Intent.ACTION_SEND) runCatching {
            (intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM))?.let { uris.add(it) }
        }
        if (intent.action == Intent.ACTION_SEND_MULTIPLE) runCatching {
            intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM)?.take(MAX_FILES+1)?.forEach { uris.add(it) }
        }
        // Some share providers put the grants and streams exclusively in ClipData.
        runCatching {
            intent.clipData?.let { clips ->
                for (index in 0 until minOf(clips.itemCount, MAX_FILES+1)) {
                    clips.getItemAt(index).uri?.let { uris.add(it) }
                }
            }
        }
        return uris.toList()
    }

    fun offer(context: Context, intent: Intent?) {
        if (intent == null || intent.action !in setOf(Intent.ACTION_VIEW, Intent.ACTION_SEND, Intent.ACTION_SEND_MULTIPLE)) return
        val uris = collect(intent)
        if (uris.isEmpty()) { errors.incrementAndGet(); return }
        if (uris.size > MAX_FILES) errors.addAndGet(uris.size - MAX_FILES)
        val app = context.applicationContext
        try {
            staging.incrementAndGet()
            executor.execute {
                try {
                    for (uri in uris.take(MAX_FILES)) {
                        try { stage(app, uri) } catch (_: Exception) { errors.incrementAndGet() }
                    }
                } finally { staging.decrementAndGet() }
            }
        } catch (_: Exception) {
            staging.decrementAndGet()
            errors.incrementAndGet()
        }
    }

    internal fun safeName(raw: String?): String {
        val clean = raw.orEmpty().replace(Regex("[\\\\/<>:\"|?*\\p{Cc}\\p{Cf}]"), "_").trim().trim('.')
        val base = if (clean.endsWith(".pdf", ignoreCase = true)) clean.dropLast(4) else clean
        return (base.take(120).ifBlank { "共享文献" }) + ".pdf"
    }

    internal fun hasPdfHeader(prefix: ByteArray): Boolean {
        // PDF magic must occur in the first 1024 bytes; PDF.js verifies structure
        // and encryption again before the library transaction.
        val magic = "%PDF-".toByteArray(Charsets.US_ASCII)
        return (0..(minOf(prefix.size, 1024) - magic.size)).any { at ->
            magic.indices.all { i -> prefix[at + i] == magic[i] }
        }
    }

    private fun stage(context: Context, uri: Uri) {
        if (uri.scheme != "content" || uri.authority.isNullOrBlank()) throw SecurityException("仅接受已授权内容")
        // Our own providers may expose other app-private files. Never act as a
        // confused deputy, even when the incoming intent was explicitly targeted.
        val provider = context.packageManager.resolveContentProvider(uri.authority!!, 0)
        if (uri.authority!!.substringAfterLast('@') == context.packageName + ".fileprovider" || provider?.packageName == context.packageName)
            throw SecurityException("不能从本应用的私有内容导入")
        if (context.checkUriPermission(uri, Process.myPid(), Process.myUid(), Intent.FLAG_GRANT_READ_URI_PERMISSION)
            != PackageManager.PERMISSION_GRANTED) throw SecurityException("缺少临时读取授权")

        val dir = directory(context)
        val remaining = synchronized(lock) {
            purge(dir)
            val existing = entries(dir)
            if (existing.size >= MAX_FILES) throw IOException("待导入队列已满")
            (MAX_PENDING_BYTES - existing.sumOf { it.optLong("size") }).coerceAtMost(MAX_BYTES)
        }
        if (remaining <= 0) throw IOException("待导入文件过大")
        var declared = -1L
        var name: String? = null
        // Some otherwise-valid providers expose only a stream and no metadata.
        runCatching { context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
            if (c.moveToFirst()) {
                val n = c.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                val size = c.getColumnIndex(OpenableColumns.SIZE)
                if (n >= 0 && !c.isNull(n)) name = c.getString(n).take(512)
                if (size >= 0 && !c.isNull(size)) declared = c.getLong(size)
            }
        } }
        if (declared > remaining) throw IOException("文件超过导入大小限制")
        val tmp = File.createTempFile("incoming-", ".part", dir)
        try {
            val md = MessageDigest.getInstance("SHA-256")
            var total = 0L
            var header = false
            context.contentResolver.openInputStream(uri)?.buffered()?.use { input ->
                tmp.outputStream().buffered().use { output ->
                    val first = ByteArray(1024)
                    var count = 0
                    while (count < first.size) {
                        val n = input.read(first, count, first.size-count)
                        if (n < 0) break
                        if (n == 0) throw IOException("文件读取中断")
                        count += n
                    }
                    header = hasPdfHeader(first.copyOf(count))
                    if (!header || count > remaining) throw IOException("文件不是 PDF")
                    md.update(first, 0, count); output.write(first, 0, count); total += count
                    val buffer = ByteArray(64 * 1024)
                    while (true) {
                        val n = input.read(buffer)
                        if (n < 0) break
                        if (n == 0) throw IOException("文件读取中断")
                        total += n
                        if (total > remaining) throw IOException("文件超过导入大小限制")
                        md.update(buffer, 0, n); output.write(buffer, 0, n)
                    }
                }
            } ?: throw IOException("无法打开文件")
            if (!header || total <= 0) throw IOException("文件不是 PDF")
            val id = md.digest().joinToString("") { "%02x".format(it.toInt() and 0xff) }
            synchronized(lock) {
                val data = pdf(dir, id); val record = metadata(dir, id)
                if (record.exists() && data.exists()) return
                if (!tmp.renameTo(data)) throw IOException("无法缓存文件")
                try {
                    val metaTmp = File.createTempFile("record-", ".part", dir)
                    try {
                        metaTmp.writeText(JSONObject().put("id", id).put("name", safeName(name)).put("size", total)
                            .put("created", System.currentTimeMillis()).toString())
                        if (!metaTmp.renameTo(record)) throw IOException("无法缓存文件")
                    } finally { metaTmp.delete() }
                } catch (e: Exception) { data.delete(); throw e }
            }
        } finally { tmp.delete() }
    }

    fun snapshot(context: Context): JSObject = synchronized(lock) {
        val dir = directory(context)
        purge(dir)
        val items = JSONArray(entries(dir))
        JSObject().put("items", items).put("staging", staging.get() > 0).put("errors", errors.get())
    }
    fun read(context: Context, id: String, offset: Long, size: Int): JSObject = synchronized(lock) {
        require(validId(id) && offset >= 0 && size in 1..MAX_CHUNK)
        val dir = directory(context)
        require(metadata(dir, id).isFile)
        val data = pdf(dir, id)
        RandomAccessFile(data, "r").use { file ->
            require(offset < file.length() && size <= file.length() - offset)
            val bytes = ByteArray(size)
            file.seek(offset); file.readFully(bytes)
            JSObject().put("data", Base64.encodeToString(bytes, Base64.NO_WRAP))
        }
    }
    fun discard(context: Context, id: String): JSObject = synchronized(lock) {
        require(validId(id))
        val dir = directory(context)
        // Acknowledge only after WebView's IndexedDB commit, or explicit cancel.
        // Report failure so the caller can retry without reimporting.
        val record = metadata(dir, id)
        val data = pdf(dir, id)
        if (data.exists() && !data.delete()) throw IOException("无法清理临时文件")
        if (record.exists() && !record.delete()) throw IOException("无法清理临时文件")
        JSObject().put("ok", true)
    }
    fun clearErrors() { errors.set(0) }
}

@InvokeArg
class SharedPdfArgs {
    var operation: String = ""
    var id: String = ""
    var offset: Long = 0
    var size: Int = 0
}

@TauriPlugin
class SharedPdfPlugin(private val activity: Activity) : Plugin(activity) {
    @Command
    fun inbox(invoke: Invoke) {
        try {
            val args = invoke.parseArgs(SharedPdfArgs::class.java)
            val result = when (args.operation) {
                "list" -> SharedPdfInbox.snapshot(activity)
                "read" -> SharedPdfInbox.read(activity, args.id, args.offset, args.size)
                "discard" -> SharedPdfInbox.discard(activity, args.id)
                "clearErrors" -> { SharedPdfInbox.clearErrors(); JSObject().put("ok", true) }
                else -> throw IllegalArgumentException("无效导入操作")
            }
            invoke.resolve(result)
        } catch (_: Exception) {
            // Never expose content URIs, native paths or provider error details.
            invoke.reject("共享文件暂时无法读取，请重试")
        }
    }
}
