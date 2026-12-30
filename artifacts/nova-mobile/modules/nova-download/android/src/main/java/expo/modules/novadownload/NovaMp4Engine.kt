package expo.modules.novadownload

import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.net.Uri
import android.os.Build
import androidx.core.app.NotificationCompat
import okhttp3.Call
import okhttp3.ConnectionPool
import okhttp3.Dispatcher
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.RandomAccessFile
import java.net.URI
import java.util.Collections
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.max
import kotlin.math.min

/**
 * Native foreground MP4 engine.
 *
 * Parallel Range chunks straight from the CDN to the phone (no VPS
 * bandwidth for direct sources), persisted chunk state for real resume,
 * single-stream Range resume when the host ignores Range, and a probe
 * that rejects fake/protection-page responses before any byte is kept.
 * Jobs live in SharedPreferences + workspace files so boot / package
 * replacement / process death can resume them without the JS runtime.
 */
internal object NovaMp4Engine {
  private const val PREFS_NAME = "nova_mp4_downloads"
  private const val DIRECT_CDN_UA =
    "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Mobile Safari/537.36"
  private const val MIN_VALID_BYTES = 128L * 1024L
  private const val MIN_PLAUSIBLE_BYTES = 1024L * 1024L
  private const val CHUNK_BYTES = 2L * 1024 * 1024
  private const val DIRECT_WORKERS = 10
  private const val VPS_WORKERS = 6

  private val client: OkHttpClient by lazy {
    OkHttpClient.Builder()
      .connectionPool(ConnectionPool(32, 90L, TimeUnit.SECONDS))
      .dispatcher(Dispatcher().apply {
        maxRequests = 96
        maxRequestsPerHost = 24
      })
      .connectTimeout(8L, TimeUnit.SECONDS)
      .readTimeout(18L, TimeUnit.SECONDS)
      .writeTimeout(15L, TimeUnit.SECONDS)
      .followRedirects(true)
      .followSslRedirects(true)
      .retryOnConnectionFailure(true)
      .build()
  }

  private val probeClient: OkHttpClient by lazy {
    client.newBuilder()
      .connectTimeout(6L, TimeUnit.SECONDS)
      .readTimeout(8L, TimeUnit.SECONDS)
      .callTimeout(10L, TimeUnit.SECONDS)
      .build()
  }

  private val jobSupervisor = Executors.newSingleThreadExecutor()

  private class JobControl(val appId: String) {
    val paused = AtomicBoolean(false)
    val cancelled = AtomicBoolean(false)
    val activeCalls: MutableSet<Call> = Collections.newSetFromMap(ConcurrentHashMap())
    @Volatile var running = false
    @Volatile var lastErrorAr: String = ""
    @Volatile var lastReasonCode: String = ""
    val bytesWritten = AtomicLong(0L)
    val inflightBytes = AtomicLong(0L)
    @Volatile var lastRecordAt: Long = 0L
    val totalBytes = AtomicLong(0L)
    val chunksDone = AtomicInteger(0)
    val chunksTotal = AtomicInteger(0)

    fun abortInflight() {
      for (call in activeCalls) runCatching { call.cancel() }
      activeCalls.clear()
    }
  }

  private val controls = ConcurrentHashMap<String, JobControl>()
  private val resultChannelEnsured = AtomicBoolean(false)

  private fun prefs(ctx: Context) =
    ctx.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

  private fun prefKey(appId: String) = "mp4:$appId"

  private fun workspaceDir(ctx: Context, appId: String): File {
    val safeName = appId.replace(Regex("[^A-Za-z0-9._-]"), "_").take(140).ifBlank { "job" }
    return File(File(ctx.applicationContext.filesDir, "nova_mp4_tmp"), safeName)
  }

  fun startOrEnqueue(
    ctx: Context,
    appId: String,
    title: String,
    description: String,
    destLocalPath: String,
    url: String,
    headersJson: String,
    vpsBaseUrl: String,
    vpsHeadersJson: String,
    metadataJson: String,
  ): Boolean {
    val safeId = appId.trim().take(180)
    if (safeId.isBlank() || url.isBlank()) return false
    val existingCtrl = controls[safeId]
    if (existingCtrl != null && existingCtrl.running &&
      !existingCtrl.paused.get() && !existingCtrl.cancelled.get()
    ) {
      NovaHlsForegroundService.ensureRunning(ctx)
      return true
    }
    controls.remove(safeId)?.let { ctrl ->
      ctrl.cancelled.set(true)
      ctrl.abortInflight()
    }
    // Preserve progress counters of a previous attempt for the same id.
    val prev = runCatching {
      JSONObject(prefs(ctx).getString(prefKey(safeId), null) ?: "{}")
    }.getOrNull()
    val record = JSONObject()
      .put("appId", safeId)
      .put("title", title.take(120))
      .put("description", description.take(240))
      .put("destLocalPath", destLocalPath)
      .put("localPath", destLocalPath)
      .put("url", url)
      .put("headersJson", headersJson)
      .put("vpsBaseUrl", vpsBaseUrl)
      .put("vpsHeadersJson", vpsHeadersJson)
      .put("metadataJson", metadataJson)
      .put("status", "pending")
      .put("bytesWritten", prev?.optLong("bytesWritten", 0L) ?: 0L)
      .put("totalBytes", prev?.optLong("totalBytes", 0L) ?: 0L)
      .put("segmentsDone", prev?.optInt("segmentsDone", 0) ?: 0)
      .put("segmentsTotal", prev?.optInt("segmentsTotal", 0) ?: 0)
      .put("reasonCode", "")
      .put("reasonMessage", "")
    prefs(ctx).edit().putString(prefKey(safeId), record.toString()).commit()
    scheduleJob(ctx, safeId)
    return true
  }

  fun pause(ctx: Context, appId: String): Boolean {
    val safeId = appId.trim().take(180)
    val ctrl = controls[safeId]
    ctrl?.paused?.set(true)
    ctrl?.abortInflight()
    val raw = prefs(ctx).getString(prefKey(safeId), null) ?: return false
    val rec = runCatching { JSONObject(raw) }.getOrNull() ?: return false
    val cur = rec.optString("status")
    if (cur == "successful" || cur == "failed") return false
    rec.put("status", "paused")
    if (ctrl != null) {
      rec.put("bytesWritten", ctrl.bytesWritten.get())
      rec.put("totalBytes", ctrl.totalBytes.get())
      rec.put("segmentsDone", ctrl.chunksDone.get())
      rec.put("segmentsTotal", ctrl.chunksTotal.get())
    }
    prefs(ctx).edit().putString(prefKey(safeId), rec.toString()).apply()
    NovaHlsForegroundService.onJobsChanged()
    return true
  }

  fun resume(ctx: Context, appId: String): Boolean {
    val safeId = appId.trim().take(180)
    val runningCtrl = controls[safeId]
    if (runningCtrl != null && runningCtrl.running &&
      !runningCtrl.paused.get() && !runningCtrl.cancelled.get()
    ) return true
    val raw = prefs(ctx).getString(prefKey(safeId), null) ?: return false
    val rec = runCatching { JSONObject(raw) }.getOrNull() ?: return false
    if (rec.optString("status") == "successful") return false
    rec.put("status", "pending")
    rec.put("reasonCode", "")
    rec.put("reasonMessage", "")
    prefs(ctx).edit().putString(prefKey(safeId), rec.toString()).commit()
    scheduleJob(ctx, safeId)
    return true
  }

  fun cancel(ctx: Context, appId: String, deleteFinal: Boolean = true): Boolean {
    val safeId = appId.trim().take(180)
    controls.remove(safeId)?.let { ctrl ->
      ctrl.cancelled.set(true)
      ctrl.abortInflight()
    }
    val raw = prefs(ctx).getString(prefKey(safeId), null)
    prefs(ctx).edit().remove(prefKey(safeId)).apply()
    runCatching { workspaceDir(ctx, safeId).deleteRecursively() }
    if (deleteFinal && raw != null) {
      runCatching {
        val rec = JSONObject(raw)
        val dest = cleanLocalPath(rec.optString("destLocalPath"))
        if (dest.isNotBlank()) {
          File(dest).delete()
          File("$dest.mpart").delete()
          File("$dest.part").delete()
        }
      }
    }
    NovaHlsForegroundService.onJobsChanged()
    return raw != null
  }

  fun forget(ctx: Context, appId: String): Boolean {
    val safeId = appId.trim().take(180)
    controls.remove(safeId)
    val existed = prefs(ctx).contains(prefKey(safeId))
    prefs(ctx).edit().remove(prefKey(safeId)).apply()
    NovaHlsForegroundService.onJobsChanged()
    return existed
  }

  fun list(ctx: Context): List<Map<String, Any>> {
    val out = ArrayList<Map<String, Any>>()
    for ((k, v) in prefs(ctx).all) {
      if (!k.startsWith("mp4:") || v !is String) continue
      val rec = runCatching { JSONObject(v) }.getOrNull() ?: continue
      val appId = rec.optString("appId")
      if (appId.isBlank()) continue
      val ctrl = controls[appId]
      val status = rec.optString("status", "unknown")
      out.add(
        mapOf(
          "appId" to appId,
          "status" to status,
          "bytesWritten" to if (ctrl != null && status == "running")
            max(rec.optLong("bytesWritten", 0L), ctrl.bytesWritten.get() + ctrl.inflightBytes.get())
          else rec.optLong("bytesWritten", 0L),
          "totalBytes" to if (ctrl != null && status == "running")
            max(rec.optLong("totalBytes", 0L), ctrl.totalBytes.get())
          else rec.optLong("totalBytes", 0L),
          "segmentsDone" to if (ctrl != null && status == "running")
            max(rec.optInt("segmentsDone", 0), ctrl.chunksDone.get())
          else rec.optInt("segmentsDone", 0),
          "segmentsTotal" to if (ctrl != null && status == "running")
            max(rec.optInt("segmentsTotal", 0), ctrl.chunksTotal.get())
          else rec.optInt("segmentsTotal", 0),
          "localPath" to rec.optString("localPath"),
          "metadataJson" to rec.optString("metadataJson", "{}"),
          "reasonCode" to rec.optString("reasonCode", ""),
          "reasonMessage" to rec.optString("reasonMessage", ""),
        )
      )
    }
    return out
  }

  fun getActiveSummaries(ctx: Context): List<HlsActiveSummary> {
    val out = ArrayList<HlsActiveSummary>()
    for ((k, v) in prefs(ctx).all) {
      if (!k.startsWith("mp4:") || v !is String) continue
      val rec = runCatching { JSONObject(v) }.getOrNull() ?: continue
      val st = rec.optString("status")
      if (st != "running" && st != "pending") continue
      val appId = rec.optString("appId")
      val ctrl = controls[appId]
      out.add(
        HlsActiveSummary(
          appId = appId,
          title = rec.optString("title", "جاري التنزيل"),
          bytesWritten = ctrl?.let { it.bytesWritten.get() + it.inflightBytes.get() } ?: rec.optLong("bytesWritten", 0L),
          segmentsDone = ctrl?.chunksDone?.get() ?: rec.optInt("segmentsDone", 0),
          segmentsTotal = ctrl?.chunksTotal?.get() ?: rec.optInt("segmentsTotal", 0),
        )
      )
    }
    return out
  }

  /** Resume every unfinished job (boot, package replaced, service restart). */
  fun resumePending(ctx: Context) {
    for ((k, v) in prefs(ctx).all) {
      if (!k.startsWith("mp4:") || v !is String) continue
      val rec = runCatching { JSONObject(v) }.getOrNull() ?: continue
      val st = rec.optString("status")
      if (st != "running" && st != "pending") continue
      val appId = rec.optString("appId")
      if (appId.isNotBlank()) scheduleJob(ctx, appId)
    }
  }

  private fun scheduleJob(ctx: Context, appId: String) {
    val existing = controls[appId]
    if (existing != null && existing.running && !existing.paused.get() && !existing.cancelled.get()) {
      NovaHlsForegroundService.ensureRunning(ctx)
      return
    }
    val ctrl = JobControl(appId).apply { running = true }
    controls[appId] = ctrl
    NovaHlsForegroundService.ensureRunning(ctx)
    jobSupervisor.submit {
      try {
        executeJob(ctx.applicationContext, appId, ctrl)
      } finally {
        ctrl.running = false
        if (controls[appId] === ctrl) controls.remove(appId)
        NovaHlsForegroundService.onJobsChanged()
      }
    }
  }

  private fun updateRecord(ctx: Context, appId: String, mutator: (JSONObject) -> Unit) {
    synchronized(this) {
      val raw = prefs(ctx).getString(prefKey(appId), null) ?: return
      val rec = runCatching { JSONObject(raw) }.getOrNull() ?: return
      mutator(rec)
      prefs(ctx).edit().putString(prefKey(appId), rec.toString()).apply()
    }
  }

  private fun executeJob(ctx: Context, appId: String, ctrl: JobControl) {
    val raw = prefs(ctx).getString(prefKey(appId), null) ?: return
    val rec = runCatching { JSONObject(raw) }.getOrNull() ?: return
    if (ctrl.cancelled.get() || ctrl.paused.get()) return
    updateRecord(ctx, appId) { it.put("status", "running") }
    NovaHlsForegroundService.onJobsChanged()

    val url = rec.optString("url")
    val destPath = cleanLocalPath(rec.optString("destLocalPath"))
    val vpsBaseUrl = rec.optString("vpsBaseUrl")
    val vpsHeaders = LinkedHashMap(parseJsonMap(rec.optString("vpsHeadersJson", "{}")))
    val sourceHeaders = parseJsonMap(rec.optString("headersJson", "{}"))
    val wsDir = workspaceDir(ctx, appId)
    if (!wsDir.exists()) wsDir.mkdirs()
    val title = rec.optString("title", "الحلقة")

    val ok = runCatching {
      download(ctx, appId, ctrl, url, destPath, sourceHeaders, vpsBaseUrl, vpsHeaders, wsDir)
    }.getOrDefault(false)

    if (ctrl.cancelled.get() || ctrl.paused.get()) return
    if (ok) {
      val finalFile = File(destPath)
      updateRecord(ctx, appId) {
        it.put("status", "successful")
        it.put("localPath", Uri.fromFile(finalFile).toString())
        it.put("bytesWritten", finalFile.length())
        it.put("totalBytes", finalFile.length())
        it.put("reasonCode", "")
        it.put("reasonMessage", "")
      }
      runCatching { wsDir.deleteRecursively() }
      postResultNotification(ctx, appId, title, true, "")
    } else {
      val reason = ctrl.lastReasonCode.ifBlank { "mp4_failed" }
      val message = ctrl.lastErrorAr.ifBlank { "تعذر تنزيل الحلقة من هذا السيرفر." }
      updateRecord(ctx, appId) {
        it.put("status", "failed")
        it.put("reasonCode", reason)
        it.put("reasonMessage", message)
        it.put("bytesWritten", ctrl.bytesWritten.get())
        it.put("totalBytes", ctrl.totalBytes.get())
      }
      postResultNotification(ctx, appId, title, false, message)
    }
  }

  private data class Probe(
    val totalBytes: Long,
    val rangeSupported: Boolean,
    val fake: Boolean,
    val messageAr: String = "",
  )

  private fun download(
    ctx: Context,
    appId: String,
    ctrl: JobControl,
    url: String,
    destPath: String,
    sourceHeaders: Map<String, String>,
    vpsBaseUrl: String,
    vpsHeaders: LinkedHashMap<String, String>,
    wsDir: File,
  ): Boolean {
    val destFile = File(destPath)
    destFile.parentFile?.mkdirs()
    val probe = probe(ctrl, url, sourceHeaders, vpsBaseUrl, vpsHeaders)
    if (ctrl.cancelled.get() || ctrl.paused.get()) return false
    if (probe.fake) {
      ctrl.lastReasonCode = "fake"
      ctrl.lastErrorAr = probe.messageAr
      return false
    }
    if (probe.totalBytes > 0) {
      ctrl.totalBytes.set(probe.totalBytes)
      val usable = runCatching { destFile.parentFile?.usableSpace ?: Long.MAX_VALUE }
        .getOrDefault(Long.MAX_VALUE)
      if (usable < probe.totalBytes + 64L * 1024 * 1024) {
        ctrl.lastErrorAr = "مساحة التخزين غير كافية لتنزيل هذه الحلقة. حرّر مساحة ثم أعد المحاولة."
        return false
      }
    }
    updateRecord(ctx, appId) { it.put("totalBytes", ctrl.totalBytes.get()) }

    val done = if (probe.rangeSupported && probe.totalBytes >= 4L * 1024 * 1024) {
      downloadMultipart(ctx, appId, ctrl, url, destFile, probe.totalBytes, sourceHeaders, vpsBaseUrl, vpsHeaders, wsDir)
    } else {
      downloadSingleStream(ctx, appId, ctrl, url, destFile, probe.totalBytes, sourceHeaders, vpsBaseUrl, vpsHeaders)
    }
    if (!done) return false

    val size = destFile.length()
    val head = readHeadBytes(destFile, 512)
    if (size < MIN_VALID_BYTES || looksLikeErrorText(head) || !isKnownVideoHead(head)) {
      ctrl.lastReasonCode = "fake"
      ctrl.lastErrorAr = "أعاد السيرفر ملفاً غير صالح بدلاً من الحلقة. جرّب سيرفراً آخر."
      runCatching { destFile.delete() }
      return false
    }
    ctrl.bytesWritten.set(size)
    ctrl.totalBytes.set(size)
    return true
  }

  private fun probe(
    ctrl: JobControl,
    url: String,
    sourceHeaders: Map<String, String>,
    vpsBaseUrl: String,
    vpsHeaders: LinkedHashMap<String, String>,
  ): Probe {
    var refreshed = false
    for (attempt in 0 until 2) {
      if (ctrl.cancelled.get() || ctrl.paused.get()) return Probe(0, false, false)
      val hdrs = buildRequestHeaders(url, sourceHeaders, vpsBaseUrl, vpsHeaders)
      val req = Request.Builder().url(url).get()
        .header("Range", "bytes=0-16383")
      hdrs.forEach { (k, v) -> req.header(k, v) }
      val call = probeClient.newCall(req.build())
      ctrl.activeCalls.add(call)
      try {
        call.execute().use { resp ->
          val code = resp.code
          if ((code == 401 || code == 403) && isFirstPartyUrl(url, vpsBaseUrl) && !refreshed) {
            refreshed = true
            if (refreshVpsTokens(vpsBaseUrl, vpsHeaders)) return@use
          }
          if (code == 401 || code == 403 || code == 404 || code == 410) {
            return Probe(0, false, true, "السيرفر رفض رابط التنزيل أو انتهت صلاحيته. جرّب سيرفراً آخر.")
          }
          if (code == 429 || code >= 500) {
            ctrl.lastErrorAr = "السيرفر مشغول مؤقتاً، تتم إعادة المحاولة…"
            return@use
          }
          if (code != 200 && code != 206) {
            return Probe(0, false, true, "تعذر التحقق من رابط التنزيل (HTTP $code). جرّب سيرفراً آخر.")
          }
          val ct = resp.header("Content-Type").orEmpty().lowercase()
          if (ct.contains("mpegurl") || ct.contains("text/html") ||
            ct.contains("application/json") || ct.contains("text/plain")
          ) {
            return Probe(0, false, true, "أعاد السيرفر صفحة حماية بدلاً من ملف الفيديو. جرّب سيرفراً آخر.")
          }
          val contentRange = resp.header("Content-Range").orEmpty()
          val rangeTotal = Regex("""bytes\s+\d+-\d+/(\d+)""").find(contentRange)
            ?.groupValues?.get(1)?.toLongOrNull() ?: 0L
          val declared = resp.body?.contentLength() ?: -1L
          val total = when {
            rangeTotal > 0 -> rangeTotal
            code == 200 && declared > 0 -> declared
            else -> 0L
          }
          if (total in 1 until MIN_PLAUSIBLE_BYTES) {
            return Probe(total, false, true, "الملف الذي أعاده السيرفر صغير جداً وليس حلقة فيديو حقيقية. جرّب سيرفراً آخر.")
          }
          val head = if (code == 206 && declared in 1..(1024L * 1024)) {
            runCatching { resp.body?.bytes() }.getOrNull()
          } else null
          if (head != null && head.isNotEmpty() &&
            (looksLikeErrorText(head) || !isKnownVideoHead(head))
          ) {
            return Probe(total, false, true, "بداية الملف ليست فيديو صالحاً. جرّب سيرفراً آخر.")
          }
          return Probe(total, code == 206 && rangeTotal > 0, false)
        }
      } catch (_: Exception) {
        if (ctrl.cancelled.get() || ctrl.paused.get()) return Probe(0, false, false)
        ctrl.lastErrorAr = "انقطع الاتصال أثناء التحقق من رابط التنزيل، تتم إعادة المحاولة…"
      } finally {
        ctrl.activeCalls.remove(call)
      }
      if (attempt < 3) runCatching { Thread.sleep(minOf(8000L, 700L shl attempt)) }
    }
    // Inconclusive probe: single-stream verifying download still validates
    // the finished file before it is ever reported complete.
    return Probe(0, false, false)
  }

  private fun downloadMultipart(
    ctx: Context,
    appId: String,
    ctrl: JobControl,
    url: String,
    destFile: File,
    totalBytes: Long,
    sourceHeaders: Map<String, String>,
    vpsBaseUrl: String,
    vpsHeaders: LinkedHashMap<String, String>,
    wsDir: File,
  ): Boolean {
    val chunkCount = ((totalBytes + CHUNK_BYTES - 1) / CHUNK_BYTES).toInt()
    val partFile = File("${destFile.absolutePath}.mpart")
    val stateFile = File(wsDir, "mp4_state.json")
    var done = BooleanArray(chunkCount)
    val saved = runCatching { JSONObject(stateFile.readText()) }.getOrNull()
    if (saved != null && saved.optLong("totalBytes") == totalBytes &&
      saved.optLong("chunkBytes") == CHUNK_BYTES && partFile.exists() &&
      partFile.length() >= totalBytes
    ) {
      val arr = saved.optJSONArray("done")
      if (arr != null && arr.length() == chunkCount) {
        done = BooleanArray(chunkCount) { arr.optBoolean(it) }
      }
    }
    if (!done.any { it }) runCatching { partFile.delete() }
    RandomAccessFile(partFile, "rw").use { it.setLength(totalBytes) }

    fun doneBytes(): Long {
      var bytes = 0L
      for (i in done.indices) if (done[i]) {
        bytes += min(CHUNK_BYTES, totalBytes - i * CHUNK_BYTES)
      }
      return bytes
    }
    var lastPersistMs = 0L
    fun persistState(force: Boolean = false) {
      synchronized(stateFile) {
        val nowMs = System.currentTimeMillis()
        if (!force && nowMs - lastPersistMs < 800L) return
        lastPersistMs = nowMs
        val arr = JSONArray()
        for (d in done) arr.put(d)
        runCatching {
          stateFile.writeText(
            JSONObject()
              .put("totalBytes", totalBytes)
              .put("chunkBytes", CHUNK_BYTES)
              .put("done", arr)
              .toString()
          )
        }
      }
    }
    persistState(true)
    ctrl.chunksTotal.set(chunkCount)
    ctrl.chunksDone.set(done.count { it })
    ctrl.bytesWritten.set(doneBytes())
    ctrl.totalBytes.set(totalBytes)
    updateRecord(ctx, appId) {
      it.put("bytesWritten", ctrl.bytesWritten.get())
      it.put("totalBytes", totalBytes)
      it.put("segmentsDone", ctrl.chunksDone.get())
      it.put("segmentsTotal", chunkCount)
    }
    NovaHlsForegroundService.onJobsChanged()

    val pending = done.indices.filter { !done[it] }
    if (pending.isEmpty()) {
      return finishPartFile(partFile, destFile)
    }
    val isVpsTarget = isFirstPartyUrl(url, vpsBaseUrl)
    val targetWorkers = when {
      isVpsTarget -> VPS_WORKERS
      totalBytes >= 24L * 1024 * 1024 -> DIRECT_WORKERS
      totalBytes >= 8L * 1024 * 1024 -> 8
      else -> 4
    }
    val workers = min(targetWorkers, pending.size)
    val pool = Executors.newFixedThreadPool(workers)
    val latch = CountDownLatch(workers)
    val nextPos = AtomicInteger(0)
    val workerFailed = AtomicBoolean(false)
    val rangeIgnored = AtomicBoolean(false)
    val consecutiveInitFails = AtomicInteger(0)
    val abortFast = AtomicBoolean(false)
    try {
      repeat(workers) {
        pool.execute {
          try {
            while (!ctrl.cancelled.get() && !ctrl.paused.get() && !rangeIgnored.get() && !abortFast.get()) {
              val pos = nextPos.getAndIncrement()
              if (pos >= pending.size) break
              val idx = pending[pos]
              val start = idx * CHUNK_BYTES
              val end = min(totalBytes, start + CHUNK_BYTES) - 1
              var chunkInflight = 0L
              val ok = try {
                fetchChunk(
                  ctrl, url, partFile, start, end, totalBytes,
                  sourceHeaders, vpsBaseUrl, vpsHeaders, rangeIgnored,
                  onBytes = { delta ->
                    chunkInflight += delta
                    ctrl.inflightBytes.addAndGet(delta)
                    val nowMs = System.currentTimeMillis()
                    if (nowMs - ctrl.lastRecordAt >= 500L) {
                      ctrl.lastRecordAt = nowMs
                      updateRecord(ctx, appId) {
                        it.put("bytesWritten", ctrl.bytesWritten.get() + ctrl.inflightBytes.get())
                        it.put("segmentsDone", ctrl.chunksDone.get())
                        it.put("segmentsTotal", chunkCount)
                      }
                      NovaHlsForegroundService.onJobsChanged()
                    }
                  },
                )
              } finally {
                ctrl.inflightBytes.addAndGet(-chunkInflight)
              }
              if (!ok) {
                if (!ctrl.cancelled.get() && !ctrl.paused.get()) {
                  workerFailed.set(true)
                  if (ctrl.chunksDone.get() == 0 && consecutiveInitFails.incrementAndGet() >= 3) {
                    abortFast.set(true)
                    ctrl.abortInflight()
                    break
                  }
                }
                continue
              }
              consecutiveInitFails.set(0)
              synchronized(done) { done[idx] = true }
              val doneNow = ctrl.chunksDone.incrementAndGet()
              val isFinalChunk = doneNow >= chunkCount
              persistState(isFinalChunk)
              val bytesNow = doneBytes()
              ctrl.bytesWritten.set(bytesNow)
              val nowRec = System.currentTimeMillis()
              if (isFinalChunk || nowRec - ctrl.lastRecordAt >= 350L) {
                ctrl.lastRecordAt = nowRec
                updateRecord(ctx, appId) {
                  it.put("bytesWritten", bytesNow)
                  it.put("segmentsDone", doneNow)
                  it.put("segmentsTotal", chunkCount)
                }
                NovaHlsForegroundService.onJobsChanged()
              }
            }
          } finally {
            latch.countDown()
          }
        }
      }
      runCatching { latch.await() }
    } finally {
      pool.shutdownNow()
      persistState(true)
    }
    if (ctrl.cancelled.get() || ctrl.paused.get()) return false
    if (rangeIgnored.get()) {
      // Host stopped honoring Range mid-flight: keep the partial bytes and
      // finish with the resumable single stream instead of restarting.
      runCatching { partFile.delete() }
      return downloadSingleStream(ctx, appId, ctrl, url, destFile, totalBytes, sourceHeaders, vpsBaseUrl, vpsHeaders)
    }
    if (workerFailed.get() || !done.all { it }) {
      if (ctrl.lastErrorAr.isBlank()) {
        ctrl.lastErrorAr = "تعذر إكمال أجزاء التنزيل. أعد المحاولة وسيستأنف من حيث توقف."
      }
      return false
    }
    return finishPartFile(partFile, destFile)
  }

  private fun finishPartFile(partFile: File, destFile: File): Boolean {
    if (destFile.exists()) destFile.delete()
    if (partFile.renameTo(destFile)) return true
    return runCatching {
      partFile.inputStream().use { input ->
        destFile.outputStream().use { output -> input.copyTo(output, 256 * 1024) }
      }
      partFile.delete()
      true
    }.getOrDefault(false)
  }

  private fun fetchChunk(
    ctrl: JobControl,
    url: String,
    partFile: File,
    start: Long,
    end: Long,
    totalBytes: Long,
    sourceHeaders: Map<String, String>,
    vpsBaseUrl: String,
    vpsHeaders: LinkedHashMap<String, String>,
    rangeIgnored: AtomicBoolean,
    onBytes: ((Long) -> Unit)? = null,
  ): Boolean {
    val expected = end - start + 1
    var refreshed = false
    for (attempt in 0 until 12) {
      if (ctrl.cancelled.get() || ctrl.paused.get() || rangeIgnored.get()) return false
      val hdrs = buildRequestHeaders(url, sourceHeaders, vpsBaseUrl, vpsHeaders)
      val req = Request.Builder().url(url).get()
        .header("Range", "bytes=$start-$end")
      hdrs.forEach { (k, v) -> req.header(k, v) }
      val call = client.newCall(req.build())
      ctrl.activeCalls.add(call)
      var retryAfterSec = 0L
      try {
        call.execute().use { resp ->
          when {
            resp.code == 200 -> {
              rangeIgnored.set(true)
              return false
            }
            resp.code == 206 -> {
              val cr = resp.header("Content-Range").orEmpty()
              if (cr.isNotBlank() && !cr.startsWith("bytes $start-")) {
                ctrl.lastErrorAr = "أعاد السيرفر نطاق بيانات غير صحيح."
                return@use
              }
              val body = resp.body ?: return@use
              var written = 0L
              RandomAccessFile(partFile, "rw").use { raf ->
                raf.seek(start)
                body.byteStream().use { input ->
                  val buf = ByteArray(256 * 1024)
                  while (written < expected) {
                    val n = input.read(buf, 0, min(buf.size.toLong(), expected - written).toInt())
                    if (n <= 0) break
                    raf.write(buf, 0, n)
                    written += n
                    onBytes?.invoke(n.toLong())
                  }
                }
              }
              if (written == expected) return true
              if (written > 0) onBytes?.invoke(-written)
              ctrl.lastErrorAr = "وصل جزء ناقص من السيرفر، تتم إعادة المحاولة…"
            }
            (resp.code == 401 || resp.code == 403) && isFirstPartyUrl(url, vpsBaseUrl) && !refreshed -> {
              refreshed = true
              refreshVpsTokens(vpsBaseUrl, vpsHeaders)
            }
            resp.code == 401 || resp.code == 403 || resp.code == 404 || resp.code == 410 -> {
              ctrl.lastErrorAr = "انتهت صلاحية رابط التنزيل أو رفضه السيرفر. جرّب سيرفراً آخر."
              return false
            }
            else -> {
              retryAfterSec = resp.header("Retry-After")?.toLongOrNull() ?: 0L
              ctrl.lastErrorAr = "السيرفر مشغول مؤقتاً، تتم إعادة المحاولة…"
            }
          }
        }
      } catch (_: Exception) {
        if (ctrl.cancelled.get() || ctrl.paused.get()) return false
        ctrl.lastErrorAr = "انقطع الاتصال أثناء التنزيل، تتم إعادة المحاولة دون فقدان التقدم…"
      } finally {
        ctrl.activeCalls.remove(call)
      }
      if (attempt < 11 && !ctrl.cancelled.get() && !ctrl.paused.get()) {
        runCatching {
          Thread.sleep(maxOf(minOf(6000L, 300L shl min(attempt, 4)), minOf(retryAfterSec * 1000L, 30000L)))
        }
      }
    }
    return false
  }

  private fun downloadSingleStream(
    ctx: Context,
    appId: String,
    ctrl: JobControl,
    url: String,
    destFile: File,
    totalBytes: Long,
    sourceHeaders: Map<String, String>,
    vpsBaseUrl: String,
    vpsHeaders: LinkedHashMap<String, String>,
  ): Boolean {
    val partFile = File("${destFile.absolutePath}.part")
    var refreshed = false
    for (round in 0 until 24) {
      if (ctrl.cancelled.get() || ctrl.paused.get()) return false
      val existing = if (partFile.exists()) partFile.length() else 0L
      if (totalBytes > 0 && existing >= totalBytes) break
      val hdrs = buildRequestHeaders(url, sourceHeaders, vpsBaseUrl, vpsHeaders)
      val req = Request.Builder().url(url).get()
      hdrs.forEach { (k, v) -> req.header(k, v) }
      if (existing > 0) req.header("Range", "bytes=$existing-")
      val call = client.newCall(req.build())
      ctrl.activeCalls.add(call)
      var completed = false
      try {
        call.execute().use { resp ->
          when {
            (resp.code == 401 || resp.code == 403) && isFirstPartyUrl(url, vpsBaseUrl) && !refreshed -> {
              refreshed = true
              refreshVpsTokens(vpsBaseUrl, vpsHeaders)
            }
            resp.code == 401 || resp.code == 403 || resp.code == 404 || resp.code == 410 -> {
              ctrl.lastReasonCode = "fake"
              ctrl.lastErrorAr = "السيرفر رفض رابط التنزيل أو انتهت صلاحيته. جرّب سيرفراً آخر."
              return false
            }
            resp.code == 416 && existing > 0 -> {
              completed = totalBytes > 0 && existing >= totalBytes
              if (!completed) runCatching { partFile.delete() }
            }
            resp.code == 200 || resp.code == 206 -> {
              val append = resp.code == 206 && existing > 0
              if (!append && existing > 0) runCatching { partFile.delete() }
              val body = resp.body ?: return@use
              var written = if (append) existing else 0L
              RandomAccessFile(partFile, "rw").use { raf ->
                if (!append) raf.setLength(0)
                raf.seek(written)
                body.byteStream().use { input ->
                  val buf = ByteArray(128 * 1024)
                  var sinceReport = 0L
                  while (true) {
                    if (ctrl.cancelled.get() || ctrl.paused.get()) break
                    val n = input.read(buf)
                    if (n <= 0) break
                    raf.write(buf, 0, n)
                    written += n
                    sinceReport += n
                    if (sinceReport >= 512 * 1024) {
                      sinceReport = 0
                      ctrl.bytesWritten.set(written)
                      updateRecord(ctx, appId) { it.put("bytesWritten", written) }
                      NovaHlsForegroundService.onJobsChanged()
                    }
                  }
                }
              }
              ctrl.bytesWritten.set(written)
              completed = totalBytes <= 0 || written >= totalBytes
              if (!completed) {
                ctrl.lastErrorAr = "انقطع الاتصال أثناء التنزيل، تتم إعادة المحاولة دون فقدان التقدم…"
              }
            }
            else -> {
              ctrl.lastErrorAr = "السيرفر مشغول مؤقتاً، تتم إعادة المحاولة…"
            }
          }
        }
      } catch (_: Exception) {
        if (ctrl.cancelled.get() || ctrl.paused.get()) return false
        ctrl.lastErrorAr = "انقطع الاتصال أثناء التنزيل، تتم إعادة المحاولة دون فقدان التقدم…"
      } finally {
        ctrl.activeCalls.remove(call)
      }
      if (completed) break
      if (round == 23) {
        if (ctrl.lastErrorAr.isBlank()) {
          ctrl.lastErrorAr = "تعذر إكمال التنزيل. أعد المحاولة وسيستأنف من حيث توقف."
        }
        return false
      }
      runCatching { Thread.sleep(minOf(15000L, 800L shl min(round, 4))) }
    }
    if (ctrl.cancelled.get() || ctrl.paused.get()) return false
    if (!partFile.exists() || partFile.length() < MIN_VALID_BYTES) {
      ctrl.lastErrorAr = "تعذر إكمال التنزيل. أعد المحاولة وسيستأنف من حيث توقف."
      return false
    }
    return finishPartFile(partFile, destFile)
  }

  private fun postResultNotification(
    ctx: Context,
    appId: String,
    title: String,
    success: Boolean,
    message: String,
  ) {
    runCatching {
      val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
        ?: return
      val channelId = "nova-downloads-complete"
      // Idempotent create, once per process, no existence-check Binder
      // round-trip (same ANR class as the foreground service).
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
        resultChannelEnsured.compareAndSet(false, true)
      ) {
        runCatching {
          nm.createNotificationChannel(
            NotificationChannel(channelId, "اكتمال التنزيلات", NotificationManager.IMPORTANCE_DEFAULT)
          )
        }.onFailure { resultChannelEnsured.set(false) }
      }
      val smallIcon = ctx.applicationInfo.icon.takeIf { it != 0 }
        ?: android.R.drawable.stat_sys_download_done
      val notif = NotificationCompat.Builder(ctx, channelId)
        .setSmallIcon(smallIcon)
        .setContentTitle(if (success) "اكتمل التنزيل" else "فشل التنزيل")
        .setContentText(if (success) title else "$title · $message")
        .setAutoCancel(true)
        .setPriority(NotificationCompat.PRIORITY_DEFAULT)
        .build()
      nm.notify(45000 + (appId.hashCode() and 0x3ff), notif)
    }
  }

  private fun cleanLocalPath(pathOrUri: String): String {
    val clean = pathOrUri.trim()
    return if (clean.startsWith("file://")) {
      Uri.parse(clean).path ?: clean.removePrefix("file://")
    } else clean
  }

  private fun isFirstPartyUrl(url: String, vpsBaseUrl: String): Boolean {
    return runCatching {
      val host = URI(url).host?.lowercase().orEmpty()
      val baseHost = if (vpsBaseUrl.isNotBlank()) URI(vpsBaseUrl).host?.lowercase().orEmpty() else ""
      host.isNotBlank() && (
        host == "anime-nova.top" ||
          host == "www.anime-nova.top" ||
          host == "animenovaa.duckdns.org" ||
          (baseHost.isNotBlank() && host == baseHost)
        )
    }.getOrDefault(false)
  }

  private fun buildRequestHeaders(
    targetUrl: String,
    extraHeaders: Map<String, String>,
    vpsBaseUrl: String,
    vpsHeaders: Map<String, String>,
  ): Map<String, String> {
    val out = LinkedHashMap<String, String>()
    if (isFirstPartyUrl(targetUrl, vpsBaseUrl)) {
      for ((k, v) in vpsHeaders) {
        if (v.isNotBlank() && !k.equals("host", true) && !k.equals("content-length", true) &&
          !k.equals("referer", true) && !k.equals("origin", true) &&
          !k.equals("range", true)
        ) {
          out[k] = v
        }
      }
    } else {
      for ((k, v) in extraHeaders) {
        val lk = k.lowercase()
        if (v.isNotBlank() && lk !in setOf(
            "host", "content-length", "x-app-token", "x-download-token",
            "x-nova-client", "x-nova-package", "x-nova-version",
            "x-nova-cert", "x-nova-tamper", "x-nova-direct-mode",
            "authorization", "range"
          )
        ) {
          out[k] = v
        }
      }
      if (out.keys.none { it.equals("user-agent", true) }) {
        out["User-Agent"] = DIRECT_CDN_UA
      }
    }
    if (out.keys.none { it.equals("accept", true) }) {
      out["Accept"] = "video/mp4,video/*;q=0.9,*/*;q=0.1"
    }
    return out
  }

  @Volatile private var lastTokenRefreshAt = 0L

  /** Renew first-party tokens natively so long background jobs survive the
   *  ~5 minute anon-token lifetime without the JS runtime. */
  fun refreshVpsTokens(
    vpsBaseUrl: String,
    vpsHeaders: LinkedHashMap<String, String>,
  ): Boolean {
    synchronized(this) {
      val now = System.currentTimeMillis()
      if (now - lastTokenRefreshAt < 20_000L) return true
      lastTokenRefreshAt = now
      val base = vpsBaseUrl.trim().trimEnd('/')
      if (base.isBlank()) return false
      val req = Request.Builder()
        .url("$base/api/auth/anon-token")
        .post("{}".toRequestBody("application/json".toMediaType()))
      for ((k, v) in vpsHeaders) {
        val lk = k.lowercase()
        if (v.isNotBlank() && lk !in setOf(
            "host", "content-length", "x-app-token", "x-download-token", "range", "accept"
          )
        ) {
          req.header(k, v)
        }
      }
      req.header("Content-Type", "application/json")
      return runCatching {
        client.newCall(req.build()).execute().use { resp ->
          if (!resp.isSuccessful) return@use false
          val json = JSONObject(resp.body?.string().orEmpty())
          val token = json.optString("token")
          val downloadToken = json.optString("downloadToken")
          if (token.isNotBlank()) vpsHeaders["X-App-Token"] = token
          if (downloadToken.isNotBlank()) vpsHeaders["X-Download-Token"] = downloadToken
          token.isNotBlank() || downloadToken.isNotBlank()
        }
      }.getOrDefault(false)
    }
  }

  private fun readHeadBytes(file: File, maxBytes: Int): ByteArray {
    return runCatching {
      file.inputStream().use { input ->
        val buf = ByteArray(maxBytes)
        var read = 0
        while (read < maxBytes) {
          val n = input.read(buf, read, maxBytes - read)
          if (n <= 0) break
          read += n
        }
        buf.copyOf(read)
      }
    }.getOrDefault(ByteArray(0))
  }

  private fun isKnownVideoHead(bytes: ByteArray): Boolean {
    if (bytes.size >= 12) {
      val box = String(bytes, 4, 4, Charsets.US_ASCII)
      if (box in setOf("ftyp", "styp", "moov", "mdat", "wide", "free", "moof")) return true
    }
    if (bytes.size >= 189 && bytes[0] == 0x47.toByte() && bytes[188] == 0x47.toByte()) return true
    if (bytes.size >= 4 &&
      bytes[0] == 0x1a.toByte() && bytes[1] == 0x45.toByte() &&
      bytes[2] == 0xdf.toByte() && bytes[3] == 0xa3.toByte()
    ) return true
    return false
  }

  private fun looksLikeErrorText(bytes: ByteArray): Boolean {
    if (bytes.isEmpty()) return true
    val head = String(bytes, 0, min(bytes.size, 96), Charsets.UTF_8)
      .trimStart().lowercase()
    return head.startsWith("<!doctype") || head.startsWith("<html") ||
      head.startsWith("<head") || head.startsWith("<body") ||
      head.startsWith("<?xml") || head.startsWith("{\"error\"") ||
      head.startsWith("{\"message\"") || head.startsWith("403 forbidden") ||
      head.startsWith("404 not found") || head.startsWith("access denied") ||
      head.startsWith("#extm3u")
  }

  private fun parseJsonMap(raw: String): Map<String, String> {
    val out = LinkedHashMap<String, String>()
    runCatching {
      val json = JSONObject(raw.ifBlank { "{}" })
      val keys = json.keys()
      while (keys.hasNext()) {
        val key = keys.next()
        val value = json.optString(key).trim()
        if (key.isNotBlank() && value.isNotBlank()) out[key] = value
      }
    }
    return out
  }
}
