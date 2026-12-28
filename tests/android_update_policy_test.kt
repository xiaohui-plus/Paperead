package com.paperead.desktop

fun main() {
    val p = UpdateTrustPolicy
    check(!p.safeVersion("0.2.50"))
    check(p.safeVersion("0.2.51"))
    check(p.newer("0.2.52","0.2.51"))
    check(!p.newer("0.2.51","0.2.52"))
    check(!p.newer("0.2.52-test","0.2.51"))
    check(!p.validDigest("") && !p.validDigest("g".repeat(64)) && p.validDigest("a".repeat(64)))
    check(p.validSize(25_000_000) && !p.validSize(0) && !p.validSize(Long.MAX_VALUE))
    val filename = "Paperead_0.2.52_android-arm64.apk"
    check(p.artifactUrl("https://paperead.cn/updates/stable/artifacts/v0.2.52/$filename","0.2.52"))
    check(p.artifactUrl("https://gitee.com/deng_xiaohui/paperead/releases/download/v0.2.52/$filename","0.2.52"))
    check(!p.artifactUrl("https://paperead.cn/updates/test/$filename","0.2.52"))
    check(!p.artifactUrl("http://paperead.cn/updates/stable/artifacts/v0.2.52/$filename","0.2.52"))
    check(!p.artifactUrl("https://paperead.cn.evil.test/updates/stable/artifacts/v0.2.52/$filename","0.2.52"))
    check(!p.artifactUrl("https://paperead.cn/updates/stable/artifacts/v0.2.51/$filename","0.2.52"))
    check(p.redirectUrl("https://gitee.com/deng_xiaohui/paperead/attach_files/123/download/$filename"))
    check(!p.redirectUrl("https://evil.test/$filename"))
    check(p.mirrorAllowed(404,false) && !p.retryableTransport(404,false))
    check(p.retryableTransport(null,true) && p.mirrorAllowed(502,false))
    check(!p.mirrorAllowed(503,false) && !p.mirrorAllowed(403,false))
    check(!p.mirrorAllowed(null,false) && !p.mirrorAllowed(200,false))
    println("Android updater trust policy PASS (stable / trusted sources / minimum version / SHA / size)")
}
