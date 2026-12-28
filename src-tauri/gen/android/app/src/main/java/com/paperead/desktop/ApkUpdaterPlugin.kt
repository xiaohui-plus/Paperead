package com.paperead.desktop

import android.app.Activity
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.appcompat.app.AppCompatActivity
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
import java.io.EOFException
import java.net.HttpURLConnection
import java.net.ConnectException
import java.net.SocketException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.net.NoRouteToHostException
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

@InvokeArg
class CheckUpdateArgs { var endpoints: List<String> = emptyList() }

@InvokeArg
class InstallUpdateArgs {
    var url: String = ""
    var fallbackUrls: List<String> = emptyList()
    var sha256: String = ""
    var version: String = ""
    var size: Long = 0
}

/** An APK is never installed silently. The system installer still requires user confirmation. */
@TauriPlugin
class ApkUpdaterPlugin(private val activity: Activity) : Plugin(activity) {
    private val operationLock = Any()
    private val checking = AtomicBoolean(false)
    private val installing = AtomicBoolean(false)
    private val awaitingInstaller = AtomicBoolean(false)
    private val foreground = AtomicBoolean(true)
    private val cancelled = AtomicBoolean(false)
    private val connection = AtomicReference<HttpURLConnection?>(null)
    private data class Progress(val stage:String="idle",val version:String="",val downloaded:Long=0,val total:Long=0,
        val attempt:Int=0,val message:String="",val code:String="",val retryable:Boolean=true)
    private val progress = AtomicReference(Progress())
    private class Failure(val code:String,message:String,val retryable:Boolean=true): IOException(message)
    private class HttpFailure(val status:Int): IOException("HTTP $status")
    private class Cancelled: IOException("已取消下载")
    private class NoSafeUpdate(message:String): IOException(message)
    private data class StableManifest(val version:String,val url:String,val sha256:String,val size:Long,
        val fallbacks:List<String>,val notes:String,val pubDate:String,val source:String)

    private fun setProgress(stage:String,version:String="",downloaded:Long=0,total:Long=0,attempt:Int=0,
                            message:String="",code:String="",retryable:Boolean=true) {
        progress.set(Progress(stage,version,downloaded,total,attempt,message,code,retryable))
    }
    private fun snapshot(): JSObject {
        val p=progress.get()
        return JSObject().apply {
            put("stage",p.stage);put("version",p.version);put("downloaded",p.downloaded);put("total",p.total)
            put("percent",if(p.total>0) ((p.downloaded*100)/p.total).coerceIn(0,100) else 0)
            put("attempt",p.attempt);put("message",p.message);put("error_code",p.code)
            put("retryable",p.retryable);put("active",installing.get());put("source","manual")
            put("permission_granted",permissionGranted())
        }
    }
    private fun permissionGranted(): Boolean =
        Build.VERSION.SDK_INT < Build.VERSION_CODES.O || activity.packageManager.canRequestPackageInstalls()
    private fun checkCancelled() { if(cancelled.get()) throw Cancelled() }

    @Command
    fun status(invoke: Invoke) { invoke.resolve(snapshot()) }

    @Command
    fun cancelUpdate(invoke: Invoke) {
        if(installing.get() && progress.get().stage in setOf("checking","downloading","installing")) {
            cancelled.set(true)
            val old=progress.get()
            setProgress("cancelling",old.version,old.downloaded,old.total,old.attempt,"正在取消下载…")
            connection.getAndSet(null)?.disconnect()
        }
        invoke.resolve(snapshot())
    }

    @Command
    fun openInstallSettings(invoke: Invoke) {
        if(permissionGranted()) { invoke.resolve(JSObject().apply { put("status","granted") }); return }
        activity.runOnUiThread {
            try {
                activity.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,Uri.parse("package:${activity.packageName}")))
                invoke.resolve(JSObject().apply { put("status","opened") })
            } catch (_: Exception) {
                invoke.resolve(errorResult("permission_required","请在系统设置→应用→Paperead→安装未知应用中允许安装。",true))
            }
        }
    }

    override fun onPause(activity: AppCompatActivity) { foreground.set(false) }
    override fun onDestroy(activity: AppCompatActivity) {
        foreground.set(false)
        cancelled.set(true)
        connection.getAndSet(null)?.disconnect()
    }

    override fun onResume(activity: AppCompatActivity) {
        foreground.set(true)
        // Returning from the system installer does not mean installation succeeded.
        // If user cancelled, allow an explicit retry and reuse only re-verified bytes.
        awaitingInstaller.set(false)
    }

    @Command
    fun checkUpdate(invoke: Invoke) {
        invoke.parseArgs(CheckUpdateArgs::class.java)
        val acquired=synchronized(operationLock){ !installing.get() && checking.compareAndSet(false,true) }
        if(!acquired) {
            invoke.resolve(errorResult("busy","正在检查或下载更新，请稍候。",true));return
        }
        Thread {
            try {
                val current=currentVersionName()
                val m=stableManifest(false)
                val fallbackList=JSArray()
                m.fallbacks.forEach { fallbackList.put(it) }
                resolveOnUi(invoke,JSObject().apply {
                    put("current",current);put("latest",m.version)
                    val newer=UpdateTrustPolicy.newer(m.version,current)
                    put("has_update",newer);put("availability",if(newer)"available" else "up-to-date")
                    put("notes",m.notes);put("pub_date",m.pubDate);put("url",m.url)
                    put("fallback_urls",fallbackList);put("size",m.size);put("sha256",m.sha256);put("source",m.source)
                })
            } catch(e:NoSafeUpdate) {
                resolveOnUi(invoke,JSObject().apply {
                    put("current",currentVersionName());put("latest","");put("has_update",false)
                    put("availability","unavailable");put("unavailable_reason",e.message)
                })
            } catch(e:Exception) {
                val f=failure(e,false);resolveOnUi(invoke,errorResult(f.code,f.message ?: "检查更新失败",f.retryable))
            } finally { checking.set(false) }
        }.start()
    }

    private fun networkUnavailable(e: Exception): Boolean =
        e is UnknownHostException || e is ConnectException || e is SocketTimeoutException ||
            e is NoRouteToHostException || e is SocketException || e is EOFException

    private fun stableManifest(forInstall:Boolean): StableManifest {
        for(endpoint in listOf(UpdateTrustPolicy.OFFICIAL_MANIFEST,UpdateTrustPolicy.GITEE_MANIFEST)) {
            if(forInstall)checkCancelled()
            val official=endpoint==UpdateTrustPolicy.OFFICIAL_MANIFEST
            val payload=try { fetchJson(endpoint,forInstall) } catch(e:Exception) {
                if(forInstall)checkCancelled()
                if(official && e is HttpFailure && e.status==503) throw NoSafeUpdate("暂无可用安全更新，请等待正式版本。")
                if(official && (e is HttpFailure && e.status==404 || networkUnavailable(e))) continue
                if(!official && e is HttpFailure && e.status==404) throw NoSafeUpdate("暂无可用安全更新，请等待正式版本。")
                throw e
            }
            val v=UpdateTrustPolicy.normalizedVersion(payload.optString("version"))
                ?: throw Failure("manifest_invalid","更新清单格式不正确，请稍后重试。",false)
            if(!UpdateTrustPolicy.safeVersion(v))throw NoSafeUpdate("暂无可用安全更新。此前版本已停止分发，请等待正式版本。")
            val url=payload.optString("url");val hash=payload.optString("sha256");val size=payload.optLong("size",0)
            if(!UpdateTrustPolicy.validDigest(hash)||!UpdateTrustPolicy.validSize(size)||!UpdateTrustPolicy.artifactUrl(url,v)||
                (official&&URL(url).host!="paperead.cn"))throw Failure("manifest_invalid","更新清单未通过安全校验，未下载任何文件。",false)
            val fallbacks=mutableListOf<String>();val array=payload.optJSONArray("fallback_urls")
            if(array!=null)for(i in 0 until minOf(array.length(),4)) {
                val item=array.optString(i);if(UpdateTrustPolicy.artifactUrl(item,v))fallbacks.add(item)
            }
            return StableManifest(v,url,hash,size,fallbacks,payload.optString("notes"),payload.optString("pub_date"),endpoint)
        }
        throw Failure("network","无法连接更新服务，请检查网络后重试。")
    }

    @Command
    fun installUpdate(invoke: Invoke) {
        val args=invoke.parseArgs(InstallUpdateArgs::class.java)
        if(!UpdateTrustPolicy.validDigest(args.sha256)||!UpdateTrustPolicy.validSize(args.size)||
            !UpdateTrustPolicy.safeVersion(args.version)||!UpdateTrustPolicy.newer(args.version,currentVersionName())||
            !UpdateTrustPolicy.artifactUrl(args.url,args.version)) {
            invoke.resolve(errorResult("manifest_changed","更新清单已过期或无效，请重新检查更新。",true));return
        }
        val acquired=synchronized(operationLock){ !awaitingInstaller.get() && !checking.get() && installing.compareAndSet(false,true) }
        if(!acquired) {
            invoke.resolve(errorResult("busy","更新正在进行，请稍候。",true));return
        }
        cancelled.set(false)
        if(!permissionGranted()) {
            setProgress("permission-required",args.version,message="需要允许 Paperead 安装未知应用。",code="permission_required")
            installing.set(false)
            invoke.resolve(errorResult("permission_required","请先允许 Paperead 安装未知应用，再返回点击重试。",true));return
        }
        setProgress("checking",args.version,message="正在确认最新安全版本…")
        Thread {
            var part: File?=null
            var handoff=false
            try {
                val m=stableManifest(true);checkCancelled()
                if(m.version!=UpdateTrustPolicy.normalizedVersion(args.version)||m.size!=args.size||
                    !m.sha256.equals(args.sha256,ignoreCase=true)||!UpdateTrustPolicy.newer(m.version,currentVersionName()))
                    throw Failure("manifest_changed","更新版本已变化，请重新检查更新。")
                val dir=File(activity.cacheDir,"paperead-updates")
                if(!dir.isDirectory&&!dir.mkdirs())throw Failure("storage","无法创建更新临时目录，请检查设备存储。")
                val target=File(dir,"Paperead_${m.version}_${m.sha256.take(12)}.apk")
                part=File(dir,target.name+".part")
                // Only app-owned update cache files, never user documents.
                dir.listFiles()?.filter { it.isFile && it.name.startsWith("Paperead_") &&
                    (it.name.endsWith(".part") || it.name.endsWith(".apk") && it.name!=target.name) }?.forEach { it.delete() }
                if(target.isFile && !verifyFile(target,m)) target.delete()
                if(!target.isFile) {
                    if(dir.usableSpace < m.size + 8L*1024*1024)throw Failure("storage","可用存储空间不足，请清理空间后重试。")
                    downloadApk(m,part)
                    checkCancelled()
                    if(!part.renameTo(target))throw Failure("storage","无法保存更新安装包，请检查存储空间。")
                }
                setProgress("installing",m.version,m.size,m.size,message="正在校验安装包签名…")
                checkCancelled()
                if(!verifyFile(target,m)){target.delete();throw Failure("integrity","安装包校验失败，未开始安装，请重新下载。")}
                try { validateApk(target,m.version) } catch(e:Exception) { target.delete();throw e }
                checkCancelled()
                handoff=true
                activity.runOnUiThread {
                    try {
                        checkCancelled()
                        if(!foreground.get()){
                            setProgress("ready",m.version,m.size,m.size,message="安装包已验证，返回应用后点击安装。")
                            invoke.resolve(JSObject().apply {put("status","ready");put("version",m.version)})
                            return@runOnUiThread
                        }
                        awaitingInstaller.set(true)
                        openInstaller(target)
                        setProgress("installer-opened",m.version,m.size,m.size,message="请在系统安装页面确认安装。若取消，可返回重试。")
                        invoke.resolve(JSObject().apply { put("status","installer_opened");put("version",m.version) })
                    } catch(e:Exception) {
                        awaitingInstaller.set(false)
                        val f=failure(e,true)
                        setProgress(if(e is Cancelled)"cancelled" else "failed",m.version,message=f.message ?: "安装失败",code=f.code,retryable=f.retryable)
                        invoke.resolve(errorResult(f.code,f.message ?: "无法打开系统安装器。",f.retryable))
                    } finally { installing.set(false) }
                }
            } catch(e:NoSafeUpdate) {
                setProgress("unavailable",args.version,message=e.message ?: "暂无可用安全更新",code="unavailable")
                resolveOnUi(invoke,errorResult("unavailable",e.message ?: "暂无可用安全更新",true))
            } catch(e:Exception) {
                val f=failure(if(cancelled.get())Cancelled() else e,true)
                setProgress(if(f.code=="cancelled")"cancelled" else "failed",args.version,message=f.message ?: "更新失败",code=f.code,retryable=f.retryable)
                resolveOnUi(invoke,errorResult(f.code,f.message ?: "更新失败，请重试。",f.retryable))
            } finally {
                connection.getAndSet(null)?.disconnect();part?.delete()
                if(!handoff)installing.set(false)
            }
        }.start()
    }

    @Suppress("DEPRECATION")
    private fun currentVersionName():String=activity.packageManager.getPackageInfo(activity.packageName,0).versionName ?: "0"

    private fun fetchJson(endpoint:String,forInstall:Boolean):JSONObject {
        val conn=openConnection(endpoint,endpoint==UpdateTrustPolicy.GITEE_MANIFEST,forInstall)
        try {
            if(conn.responseCode!=200)throw HttpFailure(conn.responseCode)
            val bytes=conn.inputStream.use { input->
                val out=java.io.ByteArrayOutputStream();val buf=ByteArray(8192)
                while(true) {
                    if(forInstall)checkCancelled()
                    val n=input.read(buf);if(n<0)break
                    if(out.size()+n>256*1024)throw Failure("manifest_invalid","更新清单过大，未继续读取。",false)
                    out.write(buf,0,n)
                };out.toByteArray()
            }
            return try { JSONObject(String(bytes,Charsets.UTF_8)) } catch(_:Exception) { throw Failure("manifest_invalid","更新清单格式错误，请稍后重试。",false) }
        } finally { closeConnection(conn,forInstall) }
    }

    private fun openConnection(endpoint:String,followTrustedRedirects:Boolean,forInstall:Boolean):HttpURLConnection {
        var url=URL(endpoint)
        repeat(6) {
            if(forInstall)checkCancelled()
            if(url.protocol!="https")throw Failure("integrity","更新必须使用安全 HTTPS 连接。",false)
            val conn=url.openConnection() as HttpURLConnection
            if(forInstall)connection.set(conn)
            conn.instanceFollowRedirects=false;conn.connectTimeout=12000;conn.readTimeout=25000
            conn.setRequestProperty("Accept","application/json, application/octet-stream")
            conn.setRequestProperty("Accept-Encoding","identity")
            conn.setRequestProperty("User-Agent","Paperead-Android-Updater")
            try {
                if(conn.responseCode !in 300..399 || !followTrustedRedirects)return conn
                val next=URL(url,conn.getHeaderField("Location") ?: throw Failure("integrity","下载跳转地址不完整。",false))
                closeConnection(conn,forInstall)
                if(!UpdateTrustPolicy.redirectUrl(next.toString()))throw Failure("integrity","下载跳转地址不可信，已停止。",false)
                url=next
            }catch(e:Exception){closeConnection(conn,forInstall);throw e}
        }
        throw Failure("integrity","下载跳转次数过多，已停止。",false)
    }

    private fun closeConnection(conn:HttpURLConnection,forInstall:Boolean) {
        if(forInstall)connection.compareAndSet(conn,null);conn.disconnect()
    }

    private fun downloadApk(m:StableManifest,part:File) {
        var last:Exception=Failure("network","无法下载更新，请稍后重试。")
        var attempt=0
        for(url in (listOf(m.url)+m.fallbacks).distinct()) {
            val official=URL(url).host=="paperead.cn"
            for(index in 0..1) {
                checkCancelled();attempt++;part.delete()
                setProgress("downloading",m.version,0,m.size,attempt,if(attempt>1)"连接备用或重试下载…" else "正在下载安装包…")
                try {
                    val conn=openConnection(url,true,true)
                    try {
                        val status=conn.responseCode
                        if(status!=200)throw HttpFailure(status)
                        if(conn.contentLengthLong>=0 && conn.contentLengthLong!=m.size)throw Failure("integrity","安装包大小与清单不一致，已停止。",false)
                        val digest=MessageDigest.getInstance("SHA-256");var count=0L;var lastReport=0L
                        conn.inputStream.use { input->part.outputStream().use { out->
                            val buf=ByteArray(64*1024)
                            while(true) {
                                checkCancelled();val n=input.read(buf);if(n<0)break
                                count+=n;if(count>m.size)throw Failure("integrity","安装包大小超出清单，已停止。",false)
                                digest.update(buf,0,n);out.write(buf,0,n)
                                val now=System.nanoTime()
                                if(now-lastReport>200_000_000L){lastReport=now;setProgress("downloading",m.version,count,m.size,attempt,"正在下载安装包…")}
                            }
                            out.fd.sync()
                        }}
                        if(count!=m.size)throw EOFException("下载提前中断")
                        val actual=digest.digest().joinToString(""){"%02x".format(it)}
                        if(!actual.equals(m.sha256,ignoreCase=true))throw Failure("integrity","安装包 SHA256 校验失败，未安装任何文件。",false)
                        setProgress("downloading",m.version,count,m.size,attempt,"下载完成，正在校验…");return
                    }finally{closeConnection(conn,true)}
                }catch(e:Exception) {
                    checkCancelled();part.delete();last=e
                    val http=(e as? HttpFailure)?.status
                    if(official && http==503)throw NoSafeUpdate("该更新已暂停分发，请等待安全版本。")
                    // Only transport interruption, missing artifact, or transient gateway errors may
                    // re-download the *same* signed bytes from a trusted mirror. Integrity/TLS/gates never do.
                    val retry=UpdateTrustPolicy.retryableTransport(http,networkUnavailable(e))
                    val mirror=UpdateTrustPolicy.mirrorAllowed(http,networkUnavailable(e))
                    if(!mirror)throw e
                    if(retry&&index==0){Thread.sleep(350L);checkCancelled()}else break
                }
            }
        }
        throw last
    }

    private fun verifyFile(file:File,m:StableManifest):Boolean {
        if(!file.isFile||file.length()!=m.size)return false
        val digest=MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input->val buf=ByteArray(64*1024);while(true){checkCancelled();val n=input.read(buf);if(n<0)break;digest.update(buf,0,n)} }
        return digest.digest().joinToString(""){"%02x".format(it)}.equals(m.sha256,ignoreCase=true)
    }

    @Suppress("DEPRECATION")
    private fun validateApk(apk:File,expectedVersion:String) {
        val pm=activity.packageManager
        val flags=if(Build.VERSION.SDK_INT>=28)PackageManager.GET_SIGNING_CERTIFICATES else PackageManager.GET_SIGNATURES
        val current=pm.getPackageInfo(activity.packageName,flags)
        val archive=pm.getPackageArchiveInfo(apk.absolutePath,flags)?:throw Failure("integrity","安装包无法验证，未开始安装。",false)
        if(archive.packageName!=activity.packageName)throw Failure("signature","安装包应用标识不匹配，未开始安装。",false)
        val oldCode=if(Build.VERSION.SDK_INT>=28)current.longVersionCode else current.versionCode.toLong()
        val newCode=if(Build.VERSION.SDK_INT>=28)archive.longVersionCode else archive.versionCode.toLong()
        if(newCode<=oldCode||UpdateTrustPolicy.normalizedVersion(archive.versionName?:"")!=UpdateTrustPolicy.normalizedVersion(expectedVersion)||
            !UpdateTrustPolicy.newer(archive.versionName?:"",current.versionName?:""))throw Failure("version","安装包版本不匹配或较旧，未开始安装。",false)
        fun signers(info:PackageInfo):Set<String> {
            val signatures=if(Build.VERSION.SDK_INT>=28)info.signingInfo?.apkContentsSigners else info.signatures
            return signatures?.map{MessageDigest.getInstance("SHA-256").digest(it.toByteArray()).joinToString(""){b->"%02x".format(b)}}?.toSet()?:emptySet()
        }
        val currentSigners=signers(current)
        if(currentSigners.isEmpty()||currentSigners!=signers(archive))throw Failure("signature","安装包签名与当前 Paperead 不一致，未开始安装。",false)
    }

    private fun openInstaller(apk:File) {
        val uri=FileProvider.getUriForFile(activity,"${activity.packageName}.fileprovider",apk)
        val intent=Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri,"application/vnd.android.package-archive")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        try {activity.startActivity(intent)}catch(_:Exception){throw Failure("installer","无法打开系统安装器，请检查系统安装权限后重试。")}
    }
    private fun failure(e:Exception,downloading:Boolean):Failure=when {
        e is Failure->e
        e is Cancelled->Failure("cancelled","已取消更新，可随时重新下载。")
        e is javax.net.ssl.SSLException->Failure("tls","更新服务的安全连接未通过验证，请检查系统日期和网络。",false)
        networkUnavailable(e)->Failure("network",if(downloading)"下载连接中断，请检查网络后重试。" else "无法连接更新服务，请检查网络后重试。")
        e is HttpFailure->Failure("service",if(e.status==404)"安装包暂不可用，请稍后重试。" else "更新服务暂不可用（HTTP ${e.status}），请稍后重试。")
        e is java.io.FileNotFoundException||e is SecurityException->Failure("storage","无法写入更新安装包，请检查存储空间和权限。")
        e is IOException && (e.message?.contains("ENOSPC")==true || e.message?.contains("No space")==true)->Failure("storage","可用存储空间不足，请清理后重试。")
        else->Failure("update_failed",if(downloading)"更新未完成，请重试。" else "检查更新失败，请稍后重试。")
    }
    private fun errorResult(code:String,message:String,retryable:Boolean):JSObject=JSObject().apply {
        put("status","error");put("error_code",code);put("error",message);put("retryable",retryable)
    }
    private fun resolveOnUi(invoke:Invoke,data:JSObject){activity.runOnUiThread{invoke.resolve(data)}}
}
