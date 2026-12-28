package com.paperead.desktop

import android.app.Activity
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.Settings
import androidx.core.content.FileProvider
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.ConnectException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.net.NoRouteToHostException
import java.net.URL
import java.security.MessageDigest

@InvokeArg
class CheckUpdateArgs {
    var endpoints: List<String> = emptyList()
}

@InvokeArg
class InstallUpdateArgs {
    var url: String = ""
    var fallbackUrls: List<String> = emptyList()
    var sha256: String = ""
    var version: String = ""
    var size: Long = 0
}

/**
 * Android 应用内更新：拉取 android.json → 下载 APK → 调起系统安装器。
 *
 * 系统不允许静默安装，最后一步必须由用户在安装器里确认；Android 8.0+
 * 首次还需要用户允许「安装未知应用」，此时会跳转到系统设置页。
 */
@TauriPlugin
class ApkUpdaterPlugin(private val activity: Activity) : Plugin(activity) {

    @Command
    fun checkUpdate(invoke: Invoke) {
        invoke.parseArgs(CheckUpdateArgs::class.java)
        Thread {
            try {
                val current = currentVersionName()
                val manifest = stableManifest()
                val fallbackList = JSArray()
                manifest.fallbacks.forEach { fallbackList.put(it) }
                val result = JSObject().apply {
                    put("current", current)
                    put("latest", manifest.version)
                    put("has_update", UpdateTrustPolicy.newer(manifest.version,current))
                    put("notes", manifest.notes)
                    put("pub_date", manifest.pubDate)
                    put("url", manifest.url)
                    put("fallback_urls", fallbackList)
                    put("size", manifest.size)
                    put("sha256", manifest.sha256)
                    put("source", manifest.source)
                }
                resolveOnUi(invoke,result)
            } catch (e: Exception) {
                rejectOnUi(invoke, e.message ?: "检查更新失败")
            }
        }.start()
    }

    private data class StableManifest(val version:String,val url:String,val sha256:String,val size:Long,
        val fallbacks:List<String>,val notes:String,val pubDate:String,val source:String)

    private fun networkUnavailable(e: Exception): Boolean =
        e is UnknownHostException || e is ConnectException || e is SocketTimeoutException || e is NoRouteToHostException

    private fun stableManifest(): StableManifest {
        var lastError = "无法连接更新服务"
        for (endpoint in listOf(UpdateTrustPolicy.OFFICIAL_MANIFEST, UpdateTrustPolicy.GITEE_MANIFEST)) {
            val official = endpoint == UpdateTrustPolicy.OFFICIAL_MANIFEST
            val payload = try { fetchJson(endpoint) } catch (e: Exception) {
                lastError = e.message ?: e.javaClass.simpleName
                if (official && e !is ManifestMissing && !networkUnavailable(e)) throw e
                continue
            }
            val latest = UpdateTrustPolicy.normalizedVersion(payload.optString("version"))
                ?: throw IOException("更新清单缺少有效版本号")
            if (!UpdateTrustPolicy.safeVersion(latest)) throw IOException("该版本已停止分发，请等待安全版本")
            val url = payload.optString("url")
            val sha = payload.optString("sha256")
            val size = payload.optLong("size",0L)
            if (!UpdateTrustPolicy.validDigest(sha) || !UpdateTrustPolicy.validSize(size) ||
                !UpdateTrustPolicy.artifactUrl(url,latest) ||
                (official && URL(url).host != "paperead.cn")) throw IOException("更新清单未通过完整性校验")
            val fallbacks = payload.optJSONArray("fallback_urls")
            val fallbackList = mutableListOf<String>()
            if (fallbacks != null) for (i in 0 until minOf(fallbacks.length(),4)) {
                val item = fallbacks.optString(i)
                if (UpdateTrustPolicy.artifactUrl(item,latest)) fallbackList.add(item)
            }
            return StableManifest(latest,url,sha,size,fallbackList,payload.optString("notes"),payload.optString("pub_date"),endpoint)
        }
        throw IOException(lastError)
    }

    @Command
    fun installUpdate(invoke: Invoke) {
        val args = invoke.parseArgs(InstallUpdateArgs::class.java)
        if (!UpdateTrustPolicy.validDigest(args.sha256) || !UpdateTrustPolicy.validSize(args.size) ||
            !UpdateTrustPolicy.safeVersion(args.version) || !UpdateTrustPolicy.newer(args.version,currentVersionName()) ||
            !UpdateTrustPolicy.artifactUrl(args.url,args.version)) {
            invoke.reject("更新清单无效或版本不高于当前版本，请重新检查更新")
            return
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
            !activity.packageManager.canRequestPackageInstalls()
        ) {
            try {
                activity.startActivity(
                    Intent(
                        Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:${activity.packageName}"),
                    )
                )
            } catch (_: Exception) {
                // 个别定制系统没有这个设置页，继续走系统安装器时的提示
            }
            invoke.reject("请先在系统设置中允许 Paperead 安装未知应用，然后重新点击更新")
            return
        }

        Thread {
            try {
                val dir = activity.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS)
                    ?: activity.cacheDir
                if (!dir.exists()) dir.mkdirs()
                val target = File(dir, "Paperead-update.apk")
                if (target.exists()) target.delete()

                val manifest = stableManifest()
                if (manifest.version != UpdateTrustPolicy.normalizedVersion(args.version) ||
                    manifest.size != args.size || !manifest.sha256.equals(args.sha256,ignoreCase=true) ||
                    !UpdateTrustPolicy.newer(manifest.version,currentVersionName())) throw IOException("更新清单已变更，请重新检查")
                val urls = (listOf(manifest.url) + manifest.fallbacks).distinct()
                downloadApk(urls, target, manifest.sha256, manifest.size)
                try {
                    validateApk(target,args.version)
                } catch (e: Exception) {
                    target.delete()
                    throw e
                }

                activity.runOnUiThread {
                    try {
                        openInstaller(target)
                        val result = JSObject()
                        result.put("status", "installer_opened")
                        invoke.resolve(result)
                    } catch (e: Exception) {
                        invoke.reject("无法打开系统安装器：${e.message ?: "未知错误"}")
                    }
                }
            } catch (e: Exception) {
                rejectOnUi(invoke, e.message ?: "下载安装包失败")
            }
        }.start()
    }

    private fun currentVersionName(): String {
        @Suppress("DEPRECATION")
        val info = activity.packageManager.getPackageInfo(activity.packageName, 0)
        return info.versionName ?: "0"
    }

    private class ManifestMissing : IOException("官网更新清单尚未发布")

    private fun fetchJson(endpoint: String): JSONObject {
        val conn = openConnection(endpoint, endpoint == UpdateTrustPolicy.GITEE_MANIFEST)
        try {
            if (conn.responseCode == 404) throw ManifestMissing()
            if (conn.responseCode != 200) throw IOException("更新服务暂不可用（HTTP ${conn.responseCode}）")
            val bytes = conn.inputStream.use { input ->
                val out = java.io.ByteArrayOutputStream()
                val buffer = ByteArray(8192)
                while (true) {
                    val size = input.read(buffer)
                    if (size < 0) break
                    if (out.size() + size > 256 * 1024) throw IOException("更新清单过大")
                    out.write(buffer,0,size)
                }
                out.toByteArray()
            }
            return JSONObject(String(bytes,Charsets.UTF_8))
        } finally { conn.disconnect() }
    }

    private fun openConnection(endpoint: String, followTrustedRedirects: Boolean): HttpURLConnection {
        var url = URL(endpoint)
        repeat(6) {
            if (url.protocol != "https") throw IOException("更新必须通过 HTTPS")
            val conn = url.openConnection() as HttpURLConnection
            conn.instanceFollowRedirects = false
            conn.connectTimeout = 15000
            conn.readTimeout = 60000
            conn.setRequestProperty("Accept", "application/json, application/octet-stream")
            conn.setRequestProperty("User-Agent", "Paperead-Android-Updater")
            try {
                if (conn.responseCode !in 300..399 || !followTrustedRedirects) return conn
                val next = URL(url, conn.getHeaderField("Location") ?: throw IOException("下载跳转缺少地址"))
                conn.disconnect()
                if (!UpdateTrustPolicy.redirectUrl(next.toString())) throw IOException("下载跳转地址不可信")
                url = next
            } catch(e: Exception) { conn.disconnect(); throw e }
        }
        throw IOException("下载跳转次数过多")
    }

    private fun downloadApk(urls: List<String>, target: File, expectedSha: String, expectedSize: Long) {
        var lastError: Exception? = null
        for (url in urls) {
            val official = URL(url).host == "paperead.cn"
            val conn = try { openConnection(url,true) } catch (e: Exception) {
                if (official && !networkUnavailable(e)) throw e
                lastError=e; continue
            }
            try {
                if (conn.responseCode != 200) throw IOException("HTTP ${conn.responseCode}")
                if (conn.contentLengthLong >= 0 && conn.contentLengthLong != expectedSize) throw IOException("安装包大小不匹配")
                val digest = MessageDigest.getInstance("SHA-256")
                var count = 0L
                conn.inputStream.use { input ->
                    target.outputStream().use { output ->
                        val buffer = ByteArray(64 * 1024)
                        while (true) {
                            val n = input.read(buffer)
                            if (n < 0) break
                            count += n
                            if (count > expectedSize) throw IOException("安装包大小超出清单")
                            digest.update(buffer,0,n)
                            output.write(buffer,0,n)
                        }
                    }
                }
                val actual = digest.digest().joinToString("") { "%02x".format(it) }
                if (count != expectedSize || !actual.equals(expectedSha,ignoreCase=true)) throw IOException("安装包 SHA256 或大小校验失败")
                return
            } catch (e: Exception) {
                lastError=e; target.delete()
                // An explicit safety gate on the official artifact is not a mirror outage.
                if (official && conn.responseCode != 404) throw e
            } finally { conn.disconnect() }
        }
        throw lastError ?: IOException("下载失败")
    }

    @Suppress("DEPRECATION")
    private fun validateApk(apk: File, expectedVersion: String) {
        val pm = activity.packageManager
        val flags = if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES else PackageManager.GET_SIGNATURES
        val current = pm.getPackageInfo(activity.packageName,flags)
        val archive = pm.getPackageArchiveInfo(apk.absolutePath,flags) ?: throw IOException("安装包无法验证")
        if (archive.packageName != activity.packageName) throw IOException("安装包应用标识不匹配")
        val oldCode = if (Build.VERSION.SDK_INT >= 28) current.longVersionCode else current.versionCode.toLong()
        val newCode = if (Build.VERSION.SDK_INT >= 28) archive.longVersionCode else archive.versionCode.toLong()
        if (newCode <= oldCode || UpdateTrustPolicy.normalizedVersion(archive.versionName ?: "") != UpdateTrustPolicy.normalizedVersion(expectedVersion) ||
            !UpdateTrustPolicy.newer(archive.versionName ?: "", current.versionName ?: "")) throw IOException("安装包版本不匹配或尝试降级")
        fun signers(info: PackageInfo): Set<String> {
            val signatures = if (Build.VERSION.SDK_INT >= 28) info.signingInfo?.apkContentsSigners else info.signatures
            return signatures?.map { signature -> MessageDigest.getInstance("SHA-256").digest(signature.toByteArray()).joinToString("") { "%02x".format(it) } }?.toSet() ?: emptySet()
        }
        val currentSigners = signers(current)
        if (currentSigners.isEmpty() || currentSigners != signers(archive)) throw IOException("安装包签名与当前 Paperead 不一致")
    }

    private fun openInstaller(apk: File) {
        val uri = FileProvider.getUriForFile(
            activity,
            "${activity.packageName}.fileprovider",
            apk,
        )
        val intent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, "application/vnd.android.package-archive")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        activity.startActivity(intent)
    }

    private fun resolveOnUi(invoke: Invoke, data: JSObject) {
        activity.runOnUiThread { invoke.resolve(data) }
    }

    private fun rejectOnUi(invoke: Invoke, message: String) {
        activity.runOnUiThread { invoke.reject(message) }
    }
}
