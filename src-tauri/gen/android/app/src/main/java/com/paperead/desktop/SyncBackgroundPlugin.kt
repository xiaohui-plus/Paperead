package com.paperead.desktop

import android.app.Activity
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.util.AtomicFile
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.URL
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.atomic.AtomicBoolean
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec
import javax.net.ssl.HttpsURLConnection

// No library content or AES key is needed here: wire events are already encrypted.
@InvokeArg
class SyncBackgroundArgs {
    var payload: String = ""
}

@TauriPlugin
class SyncBackgroundPlugin(private val activity: Activity): Plugin(activity) {
    @Command
    fun transact(invoke: Invoke) {
        Thread {
            try {
                val request = JSONObject(invoke.parseArgs(SyncBackgroundArgs::class.java).payload)
                val result = SyncBackground.transact(activity.applicationContext, request)
                activity.runOnUiThread { invoke.resolve(JSObject().apply { put("result", result.toString()) }) }
            } catch (_: Exception) {
                activity.runOnUiThread { invoke.reject("native sync background unavailable") }
            }
        }.start()
    }
}

internal object SyncBackground {
    private const val BASE = "https://paperead.cn/api/paperead/sync-v2"
    private const val PERIODIC = 203501
    private const val OPPORTUNISTIC = 203502
    private const val MAX_INBOX = 8 * 1024 * 1024
    private val lock = Any()
    private val random = SecureRandom()
    private fun storage(context: Context) = AtomicFile(File(context.noBackupFilesDir, "sync-v2-background.json"))
    private fun read(context: Context): JSONObject {
        val file = storage(context)
        return try { JSONObject(String(file.readFully(), Charsets.UTF_8)) } catch (_: Exception) { JSONObject() }
    }
    private fun save(context: Context, data: JSONObject) {
        val bytes = data.toString().toByteArray(Charsets.UTF_8)
        val file = storage(context)
        val stream = file.startWrite()
        try { stream.write(bytes); file.finishWrite(stream) }
        catch (e: Exception) { file.failWrite(stream); throw e }
    }
    private fun validId(id: String) = id.matches(Regex("[a-f0-9]{32}"))
    private fun matches(state: JSONObject, request: JSONObject) =
        state.optString("group") == request.optString("group") &&
            state.optString("device") == request.optString("device") &&
            validId(state.optString("group"))
    private fun list(a: JSONArray?): List<JSONObject> {
        val items = mutableListOf<JSONObject>()
        if (a != null) for (i in 0 until a.length()) a.optJSONObject(i)?.let { items.add(it) }
        return items
    }
    private fun ids(a: JSONArray?): Set<String> {
        val values = mutableSetOf<String>()
        if (a != null) for (i in 0 until a.length()) values.add(a.optString(i))
        return values
    }
    private fun schedule(context: Context, immediate: Boolean) {
        val scheduler = context.getSystemService(JobScheduler::class.java)
        val component = ComponentName(context, SyncBackgroundJob::class.java)
        if (scheduler.getPendingJob(PERIODIC) == null) {
            scheduler.schedule(JobInfo.Builder(PERIODIC, component)
                .setPersisted(true).setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                .setPeriodic(15 * 60 * 1000L).build())
        }
        if (immediate && scheduler.getPendingJob(OPPORTUNISTIC) == null) {
            scheduler.schedule(JobInfo.Builder(OPPORTUNISTIC, component)
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                .setMinimumLatency(5 * 1000L).setBackoffCriteria(30 * 1000L, JobInfo.BACKOFF_POLICY_EXPONENTIAL)
                .build())
        }
    }
    fun transact(context: Context, request: JSONObject): JSONObject = synchronized(lock) {
        var state = read(context)
        when (request.optString("action")) {
            "publish" -> {
                if (!request.optBoolean("enabled")) {
                    // Callers must identify the saved pairing; an unpaired JS context cannot purge another one.
                    if (matches(state, request)) {
                        storage(context).delete()
                        val scheduler = context.getSystemService(JobScheduler::class.java)
                        scheduler.cancel(PERIODIC); scheduler.cancel(OPPORTUNISTIC)
                    }
                    return@synchronized JSONObject()
                }
                require(validId(request.getString("group")) && validId(request.getString("device")))
                require(request.getString("verifier").matches(Regex("[a-f0-9]{64}")))
                if (!matches(state, request)) state = JSONObject()
                state.put("group",request.getString("group"))
                state.put("device",request.getString("device"))
                state.put("verifier",request.getString("verifier"))
                if (!state.has("epoch")) state.put("epoch", hex(ByteArray(16).also { random.nextBytes(it) }))
                state.put("cursor",maxOf(state.optLong("cursor"),request.optLong("cursor")))
                val accepted = ids(state.optJSONArray("accepted"))
                val outgoing = list(request.optJSONArray("outgoing")).filter {
                    validId(it.optString("id")) && it.optString("actor") == request.optString("device") &&
                        it.optString("cipher").length in 24..(256*1024) && !accepted.contains(it.optString("id"))
                }.take(32)
                val previous = list(state.optJSONArray("outgoing")).map { it.optString("id") }
                state.put("outgoing",JSONArray(outgoing))
                save(context,state)
                schedule(context, outgoing.any { !previous.contains(it.optString("id")) })
                JSONObject()
            }
            "drain" -> if (!matches(state,request)) JSONObject() else JSONObject()
                .put("events", state.optJSONArray("inbox") ?: JSONArray())
                .put("accepted", state.optJSONArray("accepted") ?: JSONArray())
            "confirm" -> {
                if (matches(state,request)) {
                    val eventIds = ids(request.optJSONArray("events"))
                    val accepted = ids(request.optJSONArray("accepted"))
                    state.put("inbox",JSONArray(list(state.optJSONArray("inbox")).filterNot { eventIds.contains(it.optString("id")) }))
                    state.put("accepted",JSONArray(ids(state.optJSONArray("accepted")).filterNot { accepted.contains(it) }))
                    save(context,state)
                }
                JSONObject()
            }
            else -> error("unknown action")
        }
    }
    private fun hex(bytes: ByteArray) = bytes.joinToString("") { "%02x".format(it.toInt() and 255) }
    private fun hash(bytes: ByteArray) = hex(MessageDigest.getInstance("SHA-256").digest(bytes))
    private fun proof(secret: String, message: String): String {
        val key = secret.chunked(2).map { it.toInt(16).toByte() }.toByteArray()
        return hex(Mac.getInstance("HmacSHA256").apply { init(SecretKeySpec(key,"HmacSHA256")) }
            .doFinal(message.toByteArray(Charsets.UTF_8)))
    }
    private fun request(state: JSONObject, method: String, path: String, body: ByteArray = ByteArray(0)): JSONObject {
        val timestamp = (System.currentTimeMillis()/1000).toString()
        val nonce = hex(ByteArray(16).also { random.nextBytes(it) })
        val group = state.getString("group")
        val device = state.getString("device")
        val signature = proof(state.getString("verifier"), listOf(method,path,group,device,timestamp,nonce,hash(body)).joinToString("\n"))
        // Redirects disabled: proof headers may never be forwarded to a different endpoint.
        val connection = URL(BASE+path).openConnection() as HttpsURLConnection
        try {
            connection.requestMethod = method
            connection.instanceFollowRedirects = false
            connection.connectTimeout = 8000; connection.readTimeout = 8000
            connection.setRequestProperty("X-Sync-Group",group)
            connection.setRequestProperty("X-Sync-Device",device)
            connection.setRequestProperty("X-Sync-Time",timestamp)
            connection.setRequestProperty("X-Sync-Nonce",nonce)
            connection.setRequestProperty("X-Sync-Proof",signature)
            connection.useCaches = false
            if (body.isNotEmpty()) {
                connection.doOutput = true
                connection.setRequestProperty("Content-Type","application/json")
                connection.setFixedLengthStreamingMode(body.size)
                connection.outputStream.use { it.write(body) }
            }
            check(connection.responseCode in 200..299)
            val output = java.io.ByteArrayOutputStream()
            connection.inputStream.use { stream ->
                val buffer = ByteArray(8192)
                while (true) {
                    val n = stream.read(buffer)
                    if(n < 0) break
                    check(output.size()+n <= MAX_INBOX+1024*1024)
                    output.write(buffer,0,n)
                }
            }
            return JSONObject(output.toString("UTF-8"))
        } finally { connection.disconnect() }
    }
    private fun active(context: Context, snapshot: JSONObject): Boolean = synchronized(lock) {
        val state=read(context)
        matches(state,snapshot) && state.optString("epoch")==snapshot.optString("epoch")
    }
    // Periodic and one-shot jobs may overlap; serialize only background network runs, not JS I/O.
    private val running=AtomicBoolean(false)
    fun run(context: Context, stopped: AtomicBoolean): Boolean {
        if (!running.compareAndSet(false,true)) return true
        try {
            val snapshot = synchronized(lock) { read(context) }
            if (!validId(snapshot.optString("group")) || stopped.get()) return true
            val outgoing = mutableListOf<JSONObject>()
            var bytes=0
            for (wire in list(snapshot.optJSONArray("outgoing"))) {
                val size=wire.toString().toByteArray(Charsets.UTF_8).size
                if (bytes+size>650000) break
                bytes+=size;outgoing.add(wire)
            }
            if (outgoing.isNotEmpty() && !stopped.get() && active(context,snapshot)) {
                val response=request(snapshot,"POST","/events",JSONObject().put("events",JSONArray(outgoing)).toString().toByteArray(Charsets.UTF_8))
                val accepted=ids(response.optJSONArray("accepted")).intersect(outgoing.map { it.getString("id") }.toSet())
                synchronized(lock) {
                    if (active(context,snapshot)) {
                        val state=read(context)
                        state.put("accepted",JSONArray((ids(state.optJSONArray("accepted"))+accepted).toList()))
                        state.put("outgoing",JSONArray(list(state.optJSONArray("outgoing")).filterNot { accepted.contains(it.optString("id")) }))
                        save(context,state)
                    }
                }
            }
            if (!stopped.get() && active(context,snapshot)) {
                val state = synchronized(lock) { read(context) }
                val cursor=state.optLong("cursor")
                if ((state.optJSONArray("inbox")?.toString()?.length ?: 0) < MAX_INBOX) {
                    val response=request(snapshot,"GET","/events?after="+cursor)
                    synchronized(lock) {
                        if(active(context,snapshot)) {
                            val latest=read(context)
                            val incoming=(list(latest.optJSONArray("inbox"))+list(response.optJSONArray("events"))).distinctBy { it.optString("id") }
                            val array=JSONArray(incoming)
                            if (array.toString().toByteArray(Charsets.UTF_8).size <= MAX_INBOX) {
                                latest.put("inbox",array)
                                latest.put("cursor",maxOf(latest.optLong("cursor"),response.getLong("cursor")))
                                save(context,latest)
                            }
                        }
                    }
                }
            }
            return !stopped.get()
        } catch (_: Exception) { return false } finally { running.set(false) }
    }
}

class SyncBackgroundJob: JobService() {
    private val flags=java.util.concurrent.ConcurrentHashMap<Int,AtomicBoolean>()
    override fun onStartJob(params: JobParameters): Boolean {
        val stopped=AtomicBoolean(false)
        flags[params.jobId]=stopped
        Thread {
            val success=SyncBackground.run(applicationContext,stopped)
            flags.remove(params.jobId,stopped)
            if (!stopped.get()) jobFinished(params,!success)
        }.start()
        return true
    }
    override fun onStopJob(params: JobParameters): Boolean {
        flags.remove(params.jobId)?.set(true)
        return true
    }
}
