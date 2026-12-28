package com.paperead.desktop

import android.app.Activity
import android.content.ClipData
import android.content.Intent
import android.util.Base64
import androidx.activity.result.ActivityResult
import androidx.core.content.FileProvider
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.File
import java.io.IOException
import java.io.RandomAccessFile
import java.util.UUID

/** Narrow provider: manifest paths expose only cache/annotated-export, never
 * another import, private library, source document, or arbitrary path. */
class AnnotatedExportProvider : FileProvider()

@InvokeArg
class AnnotatedExportArgs {
    var operation: String = ""
    var token: String = ""
    var filename: String = ""
    var size: Long = 0
    var offset: Long = 0
    var data: String = ""
    var mode: String = ""
}

@TauriPlugin
class AnnotatedExportPlugin(private val activity: Activity) : Plugin(activity) {
    private val lock = Any()
    private val maxBytes = 200L * 1024 * 1024
    private val chunkBytes = 256 * 1024
    private val uuid = Regex("^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$")
    private data class Job(val token: String,val dir:File,val name:String,val bytes:Long,
                           val created:Long,var offset:Long=0,var stage:String="writing")
    private var job:Job?=null
    private fun root()=File(activity.cacheDir,"annotated-export").also {
        if(!it.isDirectory&&!it.mkdirs())throw IOException("无法创建导出缓存")
    }
    private fun part(j:Job)=File(j.dir,"export.part")
    private fun exportFile(j:Job)=File(j.dir,j.name)
    private fun remove(j:Job) {
        part(j).delete();exportFile(j).delete();j.dir.delete()
        if(job?.token==j.token)job=null
    }
    private fun cleanOld(dir:File) {
        val cutoff=System.currentTimeMillis()-24L*60*60*1000
        dir.listFiles()?.filter { it.isDirectory&&uuid.matches(it.name)&&it.canonicalFile.parentFile==dir.canonicalFile
            &&it.lastModified()<cutoff&&it.name!=job?.token }?.forEach { folder ->
            folder.listFiles()?.filter { it.isFile && (it.name=="export.part"||it.name.endsWith(".pdf",true)) }
                ?.forEach { it.delete() }
            folder.delete()
        }
    }
    private fun requireJob(token:String):Job {
        require(uuid.matches(token))
        return job?.takeIf{it.token==token}?:throw IOException("导出已过期")
    }
    private fun begin(args:AnnotatedExportArgs):JSObject=synchronized(lock){
        require(args.size in 1..maxBytes)
        job?.let { old ->
            if(old.stage=="writing"&&System.currentTimeMillis()-old.created>15*60*1000)remove(old)
            else throw IOException("已有导出正在进行")
        }
        val root=root();cleanOld(root)
        val cached=root.listFiles()?.filter { it.isDirectory&&uuid.matches(it.name)&&it.canonicalFile.parentFile==root.canonicalFile }
            ?.sumOf { dir -> dir.listFiles()?.filter { it.isFile }?.sumOf { it.length() }?:0L }?:0L
        require(cached + args.size <= 600L*1024*1024)
        val id=UUID.randomUUID().toString()
        val dir=File(root,id)
        if(!dir.mkdir())throw IOException("无法创建导出缓存")
        val name=SharedPdfInbox.safeName(args.filename)
        val next=Job(id,dir,name,args.size,System.currentTimeMillis())
        try { if(!part(next).createNewFile())throw IOException("无法创建临时文件") }
        catch(e:Exception){remove(next);throw e}
        job=next
        JSObject().put("token",id)
    }
    private fun append(args:AnnotatedExportArgs):JSObject=synchronized(lock){
        val j=requireJob(args.token)
        require(j.stage=="writing"&&args.offset==j.offset&&args.data.length<=((chunkBytes+2)/3)*4)
        val bytes=Base64.decode(args.data,Base64.NO_WRAP)
        require(bytes.size in 1..chunkBytes&&j.offset+bytes.size<=j.bytes)
        RandomAccessFile(part(j),"rw").use { out ->
            require(out.length()==j.offset);out.seek(j.offset);out.write(bytes)
        }
        j.offset+=bytes.size
        JSObject().put("offset",j.offset)
    }
    private fun prepared(args:AnnotatedExportArgs):Job=synchronized(lock){
        val j=requireJob(args.token)
        require(j.stage=="writing"&&j.offset==j.bytes&&part(j).length()==j.bytes)
        val header=part(j).inputStream().use { val buffer=ByteArray(minOf(1024L,j.bytes).toInt());var n=0;while(n<buffer.size){val read=it.read(buffer,n,buffer.size-n);if(read<=0)break;n+=read};buffer.copyOf(n) }
        require(SharedPdfInbox.hasPdfHeader(header))
        if(!part(j).renameTo(exportFile(j)))throw IOException("无法完成导出")
        j.stage=args.mode
        j
    }
    @Command
    fun execute(invoke:Invoke){
        try {
            val args=invoke.parseArgs(AnnotatedExportArgs::class.java)
            when(args.operation){
                "begin" -> invoke.resolve(begin(args))
                "append" -> invoke.resolve(append(args))
                "cancel" -> invoke.resolve(synchronized(lock){
                    val j=requireJob(args.token);require(j.stage=="writing");remove(j);JSObject().put("ok",true)
                })
                "finish" -> {
                    require(args.mode=="save"||args.mode=="share")
                    val j=prepared(args)
                    activity.runOnUiThread { try {
                        if(args.mode=="share"){
                            val uri=FileProvider.getUriForFile(activity,activity.packageName+".annotated-export",exportFile(j))
                            val send=Intent(Intent.ACTION_SEND).apply{
                                type="application/pdf"
                                putExtra(Intent.EXTRA_STREAM,uri)
                                clipData=ClipData.newUri(activity.contentResolver,j.name,uri)
                                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                            }
                            activity.startActivity(Intent.createChooser(send,"分享带标记 PDF"))
                            synchronized(lock){if(job?.token==j.token)job=null}
                            // Keep this one share copy temporarily, because a recipient
                            // may read after the chooser closes. Expired copies are
                            // cleaned on the next export; Android may evict cache.
                            invoke.resolve(JSObject().put("status","chooser"))
                        }else{
                            // ACTION_CREATE_DOCUMENT creates a new document; Android
                            // automatically uses a numbered name instead of overwriting.
                            val save=Intent(Intent.ACTION_CREATE_DOCUMENT).apply{
                                addCategory(Intent.CATEGORY_OPENABLE)
                                type="application/pdf"
                                putExtra(Intent.EXTRA_TITLE,j.name)
                            }
                            startActivityForResult(invoke,save,"saved")
                        }
                    }catch(_:Exception){synchronized(lock){remove(j)};invoke.reject("无法打开系统文件操作")} }
                }
                else->throw IllegalArgumentException("无效导出操作")
            }
        }catch(_:Exception){invoke.reject("无法完成 PDF 导出，请重试")}
    }
    @ActivityCallback
    private fun saved(invoke:Invoke,result:ActivityResult){
        val j=try{synchronized(lock){val args=invoke.parseArgs(AnnotatedExportArgs::class.java);requireJob(args.token).also{require(it.stage=="save")}}}
            catch(_:Exception){invoke.reject("导出已过期");return}
        if(result.resultCode!=Activity.RESULT_OK){synchronized(lock){remove(j)};invoke.resolve(JSObject().put("status","cancelled"));return}
        val uri=result.data?.data
        if(uri?.scheme!="content"||uri.authority.isNullOrBlank()||uri.authority!!.substringAfterLast('@').startsWith(activity.packageName+".")){
            synchronized(lock){remove(j)};invoke.reject("文件保存位置无效");return
        }
        // Only the system-selected result URI is used; JS never supplies a path.
        Thread {
            var success=false
            try {
                activity.contentResolver.openOutputStream(uri,"w")?.use { out ->
                    exportFile(j).inputStream().use { it.copyTo(out,64*1024) }
                }?:throw IOException("无法打开保存位置")
                success=true
            }catch(_:Exception){}
            finally{synchronized(lock){remove(j)}}
            activity.runOnUiThread {
                if(success)invoke.resolve(JSObject().put("status","saved"))
                else invoke.reject("保存未完成，请检查系统文件选择的位置")
            }
        }.start()
    }
}
