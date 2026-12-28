package com.paperead.desktop

import java.net.URL

/** Stable updater trust policy. Test/candidate links are never recognized here. */
internal object UpdateTrustPolicy {
    const val OFFICIAL_MANIFEST = "https://paperead.cn/updates/stable/android.json"
    const val GITEE_MANIFEST = "https://gitee.com/deng_xiaohui/paperead/releases/download/latest/android.json"
    const val MIN_SAFE_VERSION = "0.2.51"
    const val MAX_APK_BYTES = 512L * 1024 * 1024
    private val versionPattern = Regex("^[0-9]{1,8}\\.[0-9]{1,8}\\.[0-9]{1,8}$")
    private val digestPattern = Regex("^[0-9a-fA-F]{64}$")

    fun normalizedVersion(value: String): String? {
        val trimmed = value.trim().removePrefix("v")
        return trimmed.takeIf { versionPattern.matches(it) }
    }
    fun newer(latest: String, current: String): Boolean {
        val a = normalizedVersion(latest)?.split(".")?.map { it.toInt() } ?: return false
        val b = normalizedVersion(current)?.split(".")?.map { it.toInt() } ?: return false
        for (i in 0..2) if (a[i] != b[i]) return a[i] > b[i]
        return false
    }
    fun safeVersion(version: String): Boolean = normalizedVersion(version)?.let { it == MIN_SAFE_VERSION || newer(it, MIN_SAFE_VERSION) } ?: false
    fun validDigest(digest: String): Boolean = digestPattern.matches(digest)
    fun validSize(size: Long): Boolean = size in 1..MAX_APK_BYTES

    // Never retry/fallback to mirrors after an integrity/TLS error or explicit safety gate.
    // All allowed mirrors must still carry exactly the manifest SHA and verified app identity.
    fun retryableTransport(status:Int?,transportInterrupted:Boolean):Boolean =
        status in setOf(408,429,502,504) || (status==null && transportInterrupted)
    fun mirrorAllowed(status:Int?,transportInterrupted:Boolean):Boolean =
        status==404 || retryableTransport(status,transportInterrupted)

    private fun secureUrl(value: String): URL? = try {
        URL(value).takeIf { it.protocol == "https" && it.userInfo == null && it.ref == null && (it.port == -1 || it.port == 443) }
    } catch (_: Exception) { null }

    fun artifactUrl(value: String, version: String): Boolean {
        val v = normalizedVersion(version) ?: return false
        val url = secureUrl(value) ?: return false
        if (url.query != null) return false
        val basename = "Paperead_${v}_android-"
        val suffix = url.path.substringAfterLast('/')
        if (!suffix.startsWith(basename) || !suffix.endsWith(".apk")) return false
        val abi = suffix.removePrefix(basename).removeSuffix(".apk")
        if (!Regex("^[A-Za-z0-9_-]+$").matches(abi)) return false
        return when (url.host.lowercase()) {
            "paperead.cn" -> url.path == "/updates/stable/artifacts/v$v/$suffix"
            "gitee.com" -> url.path == "/deng_xiaohui/paperead/releases/download/v$v/$suffix"
            "github.com" -> url.path == "/xiaohui-plus/Paperead/releases/download/v$v/$suffix"
            else -> false
        }
    }

    fun redirectUrl(value: String): Boolean {
        val url = secureUrl(value) ?: return false
        return when (url.host.lowercase()) {
            "paperead.cn" -> url.path.startsWith("/updates/stable/artifacts/")
            "gitee.com" -> url.path.startsWith("/deng_xiaohui/paperead/attach_files/") || url.path.startsWith("/deng_xiaohui/paperead/releases/download/")
            "github.com" -> url.path.startsWith("/xiaohui-plus/Paperead/releases/download/")
            "release-assets.githubusercontent.com", "objects.githubusercontent.com" -> true
            else -> false
        }
    }
}
