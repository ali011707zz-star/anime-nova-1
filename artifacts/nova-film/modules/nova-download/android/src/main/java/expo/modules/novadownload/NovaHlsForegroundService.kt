package expo.modules.novadownload

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.Uri
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.util.Base64
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import okhttp3.Call
import okhttp3.ConnectionPool
import okhttp3.Dispatcher
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.net.URI
import java.util.Collections
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import javax.crypto.Cipher
import javax.crypto.spec.IvParameterSpec
import javax.crypto.spec.SecretKeySpec

class NovaHlsForegroundService : Service() {

  companion object {
    private const val CHANNEL_ID = "nova-hls-downloads"
    private const val NOTIFICATION_ID = 44210
    const val ACTION_SYNC = "expo.modules.novadownload.HLS_SYNC"

    @Volatile
    private var activeService: NovaHlsForegroundService? = null

    // NotificationManager calls are Binder IPC. On some MIUI/Android 11
    // devices that IPC can stall for seconds, so it must never run on the
    // main thread (ANR REACT-NATIVE-1A class) and must not repeat per start.
    private val channelEnsured = AtomicBoolean(false)
    private val channelEnsureStarted = AtomicBoolean(false)
    private val notificationExecutor = Executors.newSingleThreadExecutor { runnable ->
      Thread(runnable, "NovaFilmDownloadNotifications").apply { isDaemon = true }
    }
    private val refreshQueued = AtomicBoolean(false)
    private val refreshForcePending = AtomicBoolean(false)

    fun ensureRunning(ctx: Context) {
      // Already running: refreshing is enough. Re-starting the service
      // would re-enter onStartCommand on the main thread for every job.
      activeService?.let {
        it.refreshNotification()
        return
      }
      val appCtx = ctx.applicationContext
      val intent = Intent(appCtx, NovaHlsForegroundService::class.java).apply {
        action = ACTION_SYNC
      }
      runCatching {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          ContextCompat.startForegroundService(appCtx, intent)
        } else {
          appCtx.startService(intent)
        }
      }
    }

    fun onJobsChanged() {
      activeService?.refreshNotification()
    }
  }

  private var wakeLock: PowerManager.WakeLock? = null
  @Volatile
  private var lastNotifAt = 0L

  override fun onCreate() {
    super.onCreate()
    activeService = this
    ensureChannelAsync()
    startInForeground(buildNotification("جاري تجهيز التنزيل...", "", 0, true))
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    ensureChannelAsync()
    refreshNotification(force = true)
    return START_NOT_STICKY
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onDestroy() {
    if (activeService === this) activeService = null
    releaseWakeLock()
    super.onDestroy()
  }

  private fun ensureChannelAsync() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || channelEnsured.get()) return
    if (!channelEnsureStarted.compareAndSet(false, true)) return
    val appCtx = applicationContext
    notificationExecutor.execute {
      val ok = runCatching {
        // The channel survives process death and app updates, so a
        // persisted flag lets later processes skip Binder entirely.
        val prefs = appCtx.getSharedPreferences("nova_film_download_notifications", Context.MODE_PRIVATE)
        if (!prefs.getBoolean("channel_$CHANNEL_ID", false)) {
          val nm = appCtx.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            ?: error("NotificationManager unavailable")
          // Creating a channel is idempotent; the old existence check
          // was the Binder call that ANR'd on the main thread.
          nm.createNotificationChannel(
            NotificationChannel(
              CHANNEL_ID,
              "التنزيلات السريعة",
              NotificationManager.IMPORTANCE_LOW,
            ).apply {
              setShowBadge(false)
              setSound(null, null)
              enableVibration(false)
            }
          )
          prefs.edit().putBoolean("channel_$CHANNEL_ID", true).apply()
        }
        true
      }.getOrDefault(false)
      if (ok) {
        channelEnsured.set(true)
        // Re-post now that the channel definitely exists (first install
        // may have called startForeground before async creation finished).
        refreshNotification(force = true)
      } else {
        channelEnsureStarted.set(false)
      }
    }
  }

  private fun acquireWakeLock() {
    val existing = wakeLock
    if (existing != null && existing.isHeld) return
    val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
    val wl = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "NovaDownload:HlsSync").apply {
      setReferenceCounted(false)
    }
    runCatching { wl.acquire(30L * 60L * 1000L) }
    wakeLock = wl
  }

  private fun releaseWakeLock() {
    runCatching {
      wakeLock?.let {
        if (it.isHeld) it.release()
      }
    }
    wakeLock = null
  }

  private fun startInForeground(notification: Notification) {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
    } else {
      startForeground(NOTIFICATION_ID, notification)
    }
  }

  private fun buildNotification(
    title: String,
    body: String,
    percent: Int,
    indeterminate: Boolean,
  ): Notification {
    val smallIcon = applicationInfo.icon.takeIf { it != 0 } ?: android.R.drawable.stat_sys_download
    val builder = NotificationCompat.Builder(this, CHANNEL_ID)
      .setSmallIcon(smallIcon)
      .setContentTitle(title)
      .setContentText(body)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setSilent(true)
      .setPriority(NotificationCompat.PRIORITY_LOW)
      .setProgress(100, percent.coerceIn(0, 100), indeterminate)

    runCatching {
      packageManager.getLaunchIntentForPackage(packageName)?.let { launch ->
        val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
          android.app.PendingIntent.FLAG_UPDATE_CURRENT or android.app.PendingIntent.FLAG_IMMUTABLE
        } else {
          android.app.PendingIntent.FLAG_UPDATE_CURRENT
        }
        builder.setContentIntent(android.app.PendingIntent.getActivity(this, 0, launch, flags))
      }
    }
    return builder.build()
  }

  fun refreshNotification(force: Boolean = false) {
    // notify()/startForeground() are Binder IPC too: keep them, and the
    // summary/prefs work behind them, off the main thread.
    if (force) refreshForcePending.set(true)
    if (!refreshQueued.compareAndSet(false, true)) return
    notificationExecutor.execute {
      refreshQueued.set(false)
      refreshNotificationNow(refreshForcePending.getAndSet(false))
    }
  }

  private fun refreshNotificationNow(force: Boolean) {
    val active = NovaHlsEngine.getActiveSummaries(this)
    if (active.isEmpty()) {
      releaseWakeLock()
      runCatching { stopForeground(STOP_FOREGROUND_REMOVE) }
      stopSelf()
      return
    }
    acquireWakeLock()
    val now = System.currentTimeMillis()
    if (!force && now - lastNotifAt < 750L) return
    lastNotifAt = now

    val first = active.first()
    val count = active.size
    val title = if (count > 1) {
      "جاري تنزيل $count حلقات · ${first.title}"
    } else {
      first.title
    }
    val totalSegs = first.segmentsTotal
    val doneSegs = first.segmentsDone
    val pct = if (totalSegs > 0) ((doneSegs * 100) / totalSegs).coerceIn(1, 99) else 0
    val mbDone = String.format(java.util.Locale.US, "%.1f MB", first.bytesWritten / (1024.0 * 1024.0))
    val body = if (totalSegs > 0) {
      "$pct% · $doneSegs/$totalSegs مقطع · $mbDone"
    } else {
      "جاري جلب قائمة التشغيل..."
    }
    val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
    val notif = buildNotification(title, body, pct, totalSegs <= 0)
    if (force) {
      startInForeground(notif)
    } else {
      nm?.notify(NOTIFICATION_ID, notif)
    }
  }
}

internal data class HlsActiveSummary(
  val appId: String,
  val title: String,
  val bytesWritten: Long,
  val segmentsDone: Int,
  val segmentsTotal: Int,
)

internal object NovaHlsEngine {
  private const val PREFS_NAME = "nova_hls_downloads"
  private const val DIRECT_CDN_UA =
    "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Mobile Safari/537.36"
  private const val MIN_VALID_BYTES = 128L * 1024L

  private val client: OkHttpClient by lazy {
    OkHttpClient.Builder()
      .connectionPool(ConnectionPool(16, 60L, TimeUnit.SECONDS))
      .dispatcher(Dispatcher().apply {
        maxRequests = 40
        maxRequestsPerHost = 12
      })
      .connectTimeout(8L, TimeUnit.SECONDS)
      .readTimeout(12L, TimeUnit.SECONDS)
      .writeTimeout(12L, TimeUnit.SECONDS)
      .followRedirects(true)
      .followSslRedirects(true)
      .retryOnConnectionFailure(true)
      .build()
  }

  private val jobSupervisor = Executors.newFixedThreadPool(2)

  private class JobControl(val appId: String) {
    val paused = AtomicBoolean(false)
    val cancelled = AtomicBoolean(false)
    val activeCalls: MutableSet<Call> = Collections.newSetFromMap(ConcurrentHashMap())
    @Volatile var running = false
    val bytesWritten = AtomicLong(0L)
    val totalBytes = AtomicLong(0L)
    val segmentsDone = AtomicInteger(0)
    val segmentsTotal = AtomicInteger(0)

    fun abortInflight() {
      for (call in activeCalls) {
        runCatching { call.cancel() }
      }
      activeCalls.clear()
    }
  }

  private val controls = ConcurrentHashMap<String, JobControl>()

  private fun prefs(ctx: Context) =
    ctx.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

  private fun prefKey(appId: String) = "hls:$appId"

  private fun workspaceDir(ctx: Context, appId: String): File {
    val safeName = appId.replace(Regex("[^A-Za-z0-9._-]"), "_").take(140).ifBlank { "job" }
    return File(File(ctx.applicationContext.filesDir, "nova_hls_tmp"), safeName)
  }

  fun startOrEnqueue(
    ctx: Context,
    appId: String,
    title: String,
    description: String,
    destLocalPath: String,
    quality: String,
    candidatesJson: String,
    vpsBaseUrl: String,
    vpsHeadersJson: String,
    metadataJson: String,
  ): Boolean {
    val safeId = appId.trim().take(180)
    if (safeId.isBlank()) return false

    cancel(ctx, safeId, deleteFinal = false)

    val record = JSONObject()
      .put("appId", safeId)
      .put("title", title.take(120))
      .put("description", description.take(240))
      .put("destLocalPath", destLocalPath)
      .put("localPath", destLocalPath)
      .put("quality", quality)
      .put("candidatesJson", candidatesJson)
      .put("vpsBaseUrl", vpsBaseUrl)
      .put("vpsHeadersJson", vpsHeadersJson)
      .put("metadataJson", metadataJson)
      .put("status", "pending")
      .put("bytesWritten", 0L)
      .put("totalBytes", 0L)
      .put("segmentsDone", 0)
      .put("segmentsTotal", 0)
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
    val curStatus = rec.optString("status")
    if (curStatus == "successful" || curStatus == "failed") return false
    rec.put("status", "paused")
    if (ctrl != null) {
      rec.put("bytesWritten", ctrl.bytesWritten.get())
      rec.put("totalBytes", ctrl.totalBytes.get())
      rec.put("segmentsDone", ctrl.segmentsDone.get())
      rec.put("segmentsTotal", ctrl.segmentsTotal.get())
    }
    prefs(ctx).edit().putString(prefKey(safeId), rec.toString()).apply()
    NovaHlsForegroundService.onJobsChanged()
    return true
  }

  fun resume(ctx: Context, appId: String): Boolean {
    val safeId = appId.trim().take(180)
    val raw = prefs(ctx).getString(prefKey(safeId), null) ?: return false
    val rec = runCatching { JSONObject(raw) }.getOrNull() ?: return false
    val curStatus = rec.optString("status")
    if (curStatus == "successful") return false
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
        val lp = cleanLocalPath(rec.optString("localPath"))
        if (lp.isNotBlank()) {
          File(lp).delete()
          File("$lp.part").delete()
        }
        val destLp = cleanLocalPath(rec.optString("destLocalPath"))
        if (destLp.isNotBlank() && destLp != lp) {
          File(destLp).delete()
          File("$destLp.part").delete()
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
    val all = prefs(ctx).all
    val out = ArrayList<Map<String, Any>>()
    for ((k, v) in all) {
      if (!k.startsWith("hls:") || v !is String) continue
      val rec = runCatching { JSONObject(v) }.getOrNull() ?: continue
      val appId = rec.optString("appId")
      if (appId.isBlank()) continue
      val ctrl = controls[appId]
      val status = rec.optString("status", "unknown")
      val bytesWritten = if (ctrl != null && status == "running") max(rec.optLong("bytesWritten", 0L), ctrl.bytesWritten.get()) else rec.optLong("bytesWritten", 0L)
      val totalBytes = if (ctrl != null && status == "running") max(rec.optLong("totalBytes", 0L), ctrl.totalBytes.get()) else rec.optLong("totalBytes", 0L)
      val segmentsDone = if (ctrl != null && status == "running") max(rec.optInt("segmentsDone", 0), ctrl.segmentsDone.get()) else rec.optInt("segmentsDone", 0)
      val segmentsTotal = if (ctrl != null && status == "running") max(rec.optInt("segmentsTotal", 0), ctrl.segmentsTotal.get()) else rec.optInt("segmentsTotal", 0)

      out.add(
        mapOf(
          "appId" to appId,
          "status" to status,
          "bytesWritten" to bytesWritten,
          "totalBytes" to totalBytes,
          "segmentsDone" to segmentsDone,
          "segmentsTotal" to segmentsTotal,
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
      if (!k.startsWith("hls:") || v !is String) continue
      val rec = runCatching { JSONObject(v) }.getOrNull() ?: continue
      val st = rec.optString("status")
      if (st != "running" && st != "pending") continue
      val appId = rec.optString("appId")
      val ctrl = controls[appId]
      out.add(
        HlsActiveSummary(
          appId = appId,
          title = rec.optString("title", "جاري التنزيل"),
          bytesWritten = ctrl?.bytesWritten?.get() ?: rec.optLong("bytesWritten", 0L),
          segmentsDone = ctrl?.segmentsDone?.get() ?: rec.optInt("segmentsDone", 0),
          segmentsTotal = ctrl?.segmentsTotal?.get() ?: rec.optInt("segmentsTotal", 0),
        )
      )
    }
    return out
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
        if (controls[appId] === ctrl) {
          controls.remove(appId)
        }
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

    val destLocalPath = rec.optString("destLocalPath")
    val quality = rec.optString("quality")
    val vpsBaseUrl = rec.optString("vpsBaseUrl")
    val vpsHeaders = parseJsonMap(rec.optString("vpsHeadersJson", "{}"))
    val candidates = parseCandidates(rec.optString("candidatesJson", "[]"))
    val wsDir = workspaceDir(ctx, appId)
    val segsDir = File(wsDir, "segments")
    if (!segsDir.exists()) segsDir.mkdirs()

    var sawUnsupportedPlaylist = false
    var lastErrorMsg = "تعذر تنزيل مقاطع البث لهذا السيرفر."

    for (candIdx in candidates.indices) {
      if (ctrl.cancelled.get() || ctrl.paused.get()) return
      val cand = candidates[candIdx]
      try {
        val outcome = runCandidate(ctx, appId, ctrl, candIdx, cand, quality, destLocalPath, vpsBaseUrl, vpsHeaders, wsDir, segsDir)
        if (outcome == CandidateOutcome.COMPLETED) {
          return
        }
        if (outcome == CandidateOutcome.INTERRUPTED) {
          return
        }
        if (outcome == CandidateOutcome.UNSUPPORTED_PLAYLIST) {
          sawUnsupportedPlaylist = true
        }
      } catch (e: Exception) {
        if (ctrl.cancelled.get() || ctrl.paused.get()) return
        lastErrorMsg = e.message?.take(140) ?: lastErrorMsg
      }
    }

    if (ctrl.cancelled.get() || ctrl.paused.get()) return
    updateRecord(ctx, appId) {
      it.put("status", "failed")
      it.put("reasonCode", if (sawUnsupportedPlaylist) "fallback_mp4" else "hls_failed")
      it.put("reasonMessage", lastErrorMsg)
    }
    runCatching { wsDir.deleteRecursively() }
  }

  private enum class CandidateOutcome { COMPLETED, INTERRUPTED, FAILED, UNSUPPORTED_PLAYLIST }
  private data class HlsCandidate(val url: String, val mode: String, val headers: Map<String, String>)
  private data class VariantInfo(val uri: String, val bandwidth: Long, val height: Int)
  private data class HlsSegment(
    val uri: String,
    val sequence: Long,
    val byteRangeOffset: Long = -1L,
    val byteRangeLength: Long = -1L,
    val keyUri: String? = null,
    val keyIvHex: String? = null,
  )
  private data class MediaPlaylist(
    val supported: Boolean,
    val reason: String,
    val initUri: String?,
    val segments: List<HlsSegment>,
  )
  private data class ManifestFetchResult(
    val text: String,
    val directSegsConfirmed: Boolean,
    val segReferer: String,
  )

  private fun runCandidate(
    ctx: Context,
    appId: String,
    ctrl: JobControl,
    candIdx: Int,
    cand: HlsCandidate,
    quality: String,
    destLocalPath: String,
    vpsBaseUrl: String,
    vpsHeaders: Map<String, String>,
    wsDir: File,
    segsDir: File,
  ): CandidateOutcome {
    var playlistUrl = cand.url
    val rootRes = fetchManifest(ctrl, playlistUrl, cand.headers, vpsBaseUrl, vpsHeaders) ?: return CandidateOutcome.FAILED
    if (!rootRes.text.contains("#EXTM3U")) return CandidateOutcome.FAILED

    var playlistText = rootRes.text
    var directSegsConfirmed = rootRes.directSegsConfirmed
    var segReferer = rootRes.segReferer

    val variants = parseMasterM3u8(playlistText, playlistUrl)
    if (variants.isNotEmpty()) {
      val chosen = selectBestVariant(variants, quality) ?: return CandidateOutcome.FAILED
      playlistUrl = chosen.uri
      val varRes = fetchManifest(ctrl, playlistUrl, cand.headers, vpsBaseUrl, vpsHeaders) ?: return CandidateOutcome.FAILED
      playlistText = varRes.text
      if (!varRes.directSegsConfirmed) directSegsConfirmed = false
      if (varRes.segReferer.isNotBlank()) segReferer = varRes.segReferer
    }

    val media = parseMediaM3u8(playlistText, playlistUrl)
    if (!media.supported) {
      return if (media.reason.startsWith("encrypted_")) {
        CandidateOutcome.UNSUPPORTED_PLAYLIST
      } else {
        CandidateOutcome.FAILED
      }
    }
    if (media.segments.isEmpty()) return CandidateOutcome.FAILED

    val segExtraHeaders = LinkedHashMap<String, String>(cand.headers)
    if (segReferer.isNotBlank()) {
      segExtraHeaders["Referer"] = segReferer
      runCatching {
        val u = URI(segReferer)
        if (!u.scheme.isNullOrBlank() && !u.authority.isNullOrBlank()) {
          segExtraHeaders["Origin"] = "${u.scheme}://${u.authority}"
        }
      }
    }

    val total = media.segments.size
    val stateFile = File(wsDir, "playlist_state.json")
    val signature = "${candIdx}:${cand.mode}:${total}:${media.initUri ?: ""}"
    val existingState = runCatching { JSONObject(stateFile.readText()) }.getOrNull()
    if (existingState?.optString("signature") != signature) {
      segsDir.listFiles()?.forEach { runCatching { it.delete() } }
      File(wsDir, "init.bin").delete()
      stateFile.writeText(JSONObject().put("signature", signature).toString())
    }

    if (ctrl.cancelled.get() || ctrl.paused.get()) return CandidateOutcome.INTERRUPTED

    // Download init segment if present
    val initFile = File(wsDir, "init.bin")
    var initBytesLong = if (initFile.exists() && initFile.length() > 0L) initFile.length() else 0L
    if (!media.initUri.isNullOrBlank() && initBytesLong == 0L) {
      val initBytes = fetchBytesWithRetry(ctrl, media.initUri, segExtraHeaders, vpsBaseUrl, vpsHeaders)
        ?: return if (ctrl.cancelled.get() || ctrl.paused.get()) CandidateOutcome.INTERRUPTED else CandidateOutcome.FAILED
      val tmpInit = File(wsDir, "init.bin.tmp")
      tmpInit.writeBytes(initBytes)
      if (!tmpInit.renameTo(initFile)) {
        initFile.writeBytes(initBytes)
        tmpInit.delete()
      }
      initBytesLong = initFile.length()
    }

    // Count already cached segments for instant pause/resume
    var preDone = 0
    var preBytes = initBytesLong
    val pendingIndices = ArrayList<Int>(total)
    for (idx in 0 until total) {
      val segFile = segmentFile(segsDir, idx)
      if (segFile.exists() && segFile.length() > 0L) {
        preDone++
        preBytes += segFile.length()
      } else {
        pendingIndices.add(idx)
      }
    }

    ctrl.segmentsTotal.set(total)
    ctrl.segmentsDone.set(preDone)
    ctrl.bytesWritten.set(preBytes)
    if (preDone > 0 && preDone < total) {
      ctrl.totalBytes.set(max(preBytes, (preBytes * total) / preDone))
    } else if (preDone >= total) {
      ctrl.totalBytes.set(preBytes)
    } else {
      ctrl.totalBytes.set(0L)
    }
    updateRecord(ctx, appId) {
      it.put("segmentsTotal", total)
      it.put("segmentsDone", preDone)
      it.put("bytesWritten", ctrl.bytesWritten.get())
      it.put("totalBytes", ctrl.totalBytes.get())
    }
    NovaHlsForegroundService.onJobsChanged()

    val isDirectMode = cand.mode == "direct" || cand.mode == "direct-unwrapped" || (cand.mode == "vps-direct-segs" && directSegsConfirmed)
    val concurrency = min(if (isDirectMode) 10 else 6, max(1, pendingIndices.size))

    if (pendingIndices.isNotEmpty()) {
      val keyCache = ConcurrentHashMap<String, ByteArray>()
      val pool = Executors.newFixedThreadPool(concurrency)
      val latch = CountDownLatch(concurrency)
      val nextPos = AtomicInteger(0)
      val workerFailed = AtomicBoolean(false)
      val hasInit = !media.initUri.isNullOrBlank()

      try {
        for (w in 0 until concurrency) {
          pool.execute {
            try {
              while (!ctrl.cancelled.get() && !ctrl.paused.get() && !workerFailed.get()) {
                val pos = nextPos.getAndIncrement()
                if (pos >= pendingIndices.size) break
                val segIdx = pendingIndices[pos]
                val seg = media.segments[segIdx]
                val segHeaders = if (seg.byteRangeLength > 0 && seg.byteRangeOffset >= 0) {
                  LinkedHashMap(segExtraHeaders).apply {
                    put("Range", "bytes=${seg.byteRangeOffset}-${seg.byteRangeOffset + seg.byteRangeLength - 1}")
                  }
                } else segExtraHeaders
                val fetchedFull = fetchBytesWithRetry(ctrl, seg.uri, segHeaders, vpsBaseUrl, vpsHeaders)
                // Some CDNs ignore Range and return the whole file: slice it.
                val fetched = if (fetchedFull != null && seg.byteRangeLength > 0 &&
                    fetchedFull.size.toLong() > seg.byteRangeLength &&
                    seg.byteRangeOffset + seg.byteRangeLength <= fetchedFull.size.toLong()) {
                  fetchedFull.copyOfRange(seg.byteRangeOffset.toInt(), (seg.byteRangeOffset + seg.byteRangeLength).toInt())
                } else fetchedFull
                val rawBytes = if (fetched != null && !seg.keyUri.isNullOrBlank()) {
                  decryptAes128Segment(ctrl, fetched, seg, segExtraHeaders, vpsBaseUrl, vpsHeaders, keyCache)
                } else fetched
                if (rawBytes == null) {
                  if (!ctrl.cancelled.get() && !ctrl.paused.get()) {
                    workerFailed.set(true)
                    ctrl.abortInflight()
                  }
                  break
                }
                val stripped = if (hasInit) rawBytes else stripFakeImagePrefix(rawBytes)
                val segOut = segmentFile(segsDir, segIdx)
                val segTmp = File(segsDir, "${segOut.name}.tmp")
                segTmp.writeBytes(stripped)
                if (!segTmp.renameTo(segOut)) {
                  segOut.writeBytes(stripped)
                  segTmp.delete()
                }
                val doneNow = ctrl.segmentsDone.incrementAndGet()
                val bytesNow = ctrl.bytesWritten.addAndGet(stripped.size.toLong())
                val estTotal = if (doneNow in 1 until total) {
                  max(bytesNow, (bytesNow * total) / doneNow)
                } else bytesNow
                ctrl.totalBytes.set(estTotal)
                if (doneNow % 4 == 0 || doneNow == total) {
                  updateRecord(ctx, appId) {
                    it.put("segmentsDone", doneNow)
                    it.put("bytesWritten", bytesNow)
                    it.put("totalBytes", estTotal)
                  }
                }
                NovaHlsForegroundService.onJobsChanged()
              }
            } finally {
              latch.countDown()
            }
          }
        }
        runCatching { latch.await() }
      } finally {
        pool.shutdownNow()
      }

      if (ctrl.cancelled.get() || ctrl.paused.get()) return CandidateOutcome.INTERRUPTED
      if (workerFailed.get()) {
        // Clear partial mismatched segments before falling back to next candidate
        segsDir.listFiles()?.forEach { runCatching { it.delete() } }
        initFile.delete()
        stateFile.delete()
        return CandidateOutcome.FAILED
      }
    }

    // Verify all segments present & merge atomically via FileChannel
    for (idx in 0 until total) {
      val f = segmentFile(segsDir, idx)
      if (!f.exists() || f.length() <= 0L) return CandidateOutcome.FAILED
    }

    val firstHead = readHeadBytes(if (initFile.exists() && initFile.length() > 0L) initFile else segmentFile(segsDir, 0), 512)
    val isMp4 = !media.initUri.isNullOrBlank() || isIsoBmffHeader(firstHead)
    val finalExt = if (isMp4) ".mp4" else ".ts"
    val targetFile = File(replaceExtension(cleanLocalPath(destLocalPath), finalExt))
    targetFile.parentFile?.mkdirs()
    val partOut = File("${targetFile.absolutePath}.part")
    if (partOut.exists()) partOut.delete()

    BufferedOutputStream(FileOutputStream(partOut), 256 * 1024).use { bos ->
      val buf = ByteArray(128 * 1024)
      if (initFile.exists() && initFile.length() > 0L) {
        copyFileToStream(initFile, bos, buf)
      }
      for (idx in 0 until total) {
        if (ctrl.cancelled.get() || ctrl.paused.get()) {
          runCatching { partOut.delete() }
          return CandidateOutcome.INTERRUPTED
        }
        copyFileToStream(segmentFile(segsDir, idx), bos, buf)
      }
      bos.flush()
    }

    val mergedSize = partOut.length()
    val mergedHead = readHeadBytes(partOut, 512)
    if (mergedSize < MIN_VALID_BYTES || looksLikeErrorText(mergedHead) || !isKnownVideoHead(mergedHead)) {
      partOut.delete()
      return CandidateOutcome.FAILED
    }

    if (targetFile.exists()) targetFile.delete()
    val origDest = File(cleanLocalPath(destLocalPath))
    if (origDest.absolutePath != targetFile.absolutePath && origDest.exists()) origDest.delete()
    if (!partOut.renameTo(targetFile)) {
      FileInputStream(partOut).use { fis ->
        FileOutputStream(targetFile).use { fos ->
          fis.channel.transferTo(0, mergedSize, fos.channel)
        }
      }
      partOut.delete()
    }

    val finalUri = Uri.fromFile(targetFile).toString()
    updateRecord(ctx, appId) {
      it.put("status", "successful")
      it.put("localPath", finalUri)
      it.put("bytesWritten", mergedSize)
      it.put("totalBytes", mergedSize)
      it.put("segmentsDone", total)
      it.put("segmentsTotal", total)
      it.put("reasonCode", "")
      it.put("reasonMessage", "")
    }
    runCatching { wsDir.deleteRecursively() }
    return CandidateOutcome.COMPLETED
  }

  private fun copyFileToStream(src: File, out: BufferedOutputStream, buf: ByteArray) {
    FileInputStream(src).use { fis ->
      while (true) {
        val n = fis.read(buf)
        if (n <= 0) break
        out.write(buf, 0, n)
      }
    }
  }

  private fun segmentFile(segsDir: File, idx: Int): File =
    File(segsDir, String.format(java.util.Locale.US, "%06d.bin", idx))

  private fun cleanLocalPath(pathOrUri: String): String {
    val clean = pathOrUri.trim()
    return if (clean.startsWith("file://")) {
      Uri.parse(clean).path ?: clean.removePrefix("file://")
    } else clean
  }

  private fun replaceExtension(path: String, ext: String): String {
    val re = Regex("""\.(?:mp4|ts|m4v|mkv|webm)$""", RegexOption.IGNORE_CASE)
    return if (re.containsMatchIn(path)) re.replace(path, ext) else "$path$ext"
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
    acceptHeader: String,
  ): Map<String, String> {
    val out = LinkedHashMap<String, String>()
    if (isFirstPartyUrl(targetUrl, vpsBaseUrl)) {
      for ((k, v) in vpsHeaders) {
        if (v.isNotBlank() && !k.equals("host", true) && !k.equals("content-length", true) &&
          !k.equals("referer", true) && !k.equals("origin", true)
        ) {
          out[k] = v
        }
      }
    } else {
      for ((k, v) in extraHeaders) {
        val lk = k.lowercase()
        if (v.isNotBlank() && lk !in setOf(
            "host", "content-length", "x-app-token", "x-download-token",
            "x-nova-client", "x-nova-package", "x-nova-version", "authorization"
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
      out["Accept"] = acceptHeader
    }
    return out
  }

  private fun fetchManifest(
    ctrl: JobControl,
    url: String,
    extraHeaders: Map<String, String>,
    vpsBaseUrl: String,
    vpsHeaders: Map<String, String>,
  ): ManifestFetchResult? {
    if (ctrl.cancelled.get() || ctrl.paused.get()) return null
    val hdrs = buildRequestHeaders(
      url,
      extraHeaders,
      vpsBaseUrl,
      vpsHeaders,
      "application/vnd.apple.mpegurl, application/x-mpegURL, text/plain, */*",
    )
    val reqBuilder = Request.Builder().url(url).get()
    hdrs.forEach { (k, v) -> reqBuilder.header(k, v) }
    val call = client.newCall(reqBuilder.build())
    ctrl.activeCalls.add(call)
    return try {
      call.execute().use { resp ->
        if (!resp.isSuccessful) return null
        val directHdr = resp.header("X-Nova-Direct-Segs")
        val directConfirmed = directHdr != "0"
        val encodedRef = resp.header("X-Nova-Seg-Referer").orEmpty().trim()
        val segReferer = if (encodedRef.isNotBlank()) {
          runCatching { String(Base64.decode(encodedRef, Base64.DEFAULT), Charsets.UTF_8).trim() }.getOrDefault("")
        } else ""
        val text = resp.body?.string().orEmpty()
        ManifestFetchResult(text, directConfirmed, segReferer)
      }
    } catch (_: Exception) {
      null
    } finally {
      ctrl.activeCalls.remove(call)
    }
  }

  /** AES-128 HLS segment decryption (key fetched phone-to-CDN, cached per key URI). */
  private fun decryptAes128Segment(
    ctrl: JobControl,
    bytes: ByteArray,
    seg: HlsSegment,
    extraHeaders: Map<String, String>,
    vpsBaseUrl: String,
    vpsHeaders: Map<String, String>,
    keyCache: ConcurrentHashMap<String, ByteArray>,
  ): ByteArray? {
    val keyUri = seg.keyUri ?: return null
    val key = keyCache[keyUri] ?: run {
      val fetched = fetchBytesWithRetry(ctrl, keyUri, extraHeaders, vpsBaseUrl, vpsHeaders) ?: return null
      if (fetched.size < 16) return null
      val trimmed = fetched.copyOfRange(0, 16)
      keyCache.putIfAbsent(keyUri, trimmed)
      keyCache[keyUri] ?: trimmed
    }
    val iv = ByteArray(16)
    val ivHex = seg.keyIvHex?.trim()?.removePrefix("0x")?.removePrefix("0X").orEmpty()
    if (ivHex.isNotBlank()) {
      val padded = ivHex.padStart(32, '0').takeLast(32)
      for (i in 0 until 16) {
        iv[i] = padded.substring(i * 2, i * 2 + 2).toIntOrNull(16)?.toByte() ?: 0
      }
    } else {
      var seq = seg.sequence
      for (i in 15 downTo 0) { iv[i] = (seq and 0xFF).toByte(); seq = seq ushr 8 }
    }
    return runCatching {
      val cipher = Cipher.getInstance("AES/CBC/PKCS5Padding")
      cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), IvParameterSpec(iv))
      cipher.doFinal(bytes)
    }.getOrNull()
  }

  private fun fetchBytesWithRetry(
    ctrl: JobControl,
    url: String,
    extraHeaders: Map<String, String>,
    vpsBaseUrl: String,
    vpsHeaders: Map<String, String>,
  ): ByteArray? {
    val hdrs = buildRequestHeaders(url, extraHeaders, vpsBaseUrl, vpsHeaders, "*/*")
    for (attempt in 0 until 3) {
      if (ctrl.cancelled.get() || ctrl.paused.get()) return null
      val reqBuilder = Request.Builder().url(url).get()
      hdrs.forEach { (k, v) -> reqBuilder.header(k, v) }
      val call = client.newCall(reqBuilder.build())
      ctrl.activeCalls.add(call)
      try {
        call.execute().use { resp ->
          if (resp.isSuccessful) {
            val bytes = resp.body?.bytes()
            if (bytes != null && bytes.isNotEmpty()) return bytes
          }
        }
      } catch (_: Exception) {
        if (ctrl.cancelled.get() || ctrl.paused.get()) return null
      } finally {
        ctrl.activeCalls.remove(call)
      }
      if (attempt < 2 && !ctrl.cancelled.get() && !ctrl.paused.get()) {
        runCatching { Thread.sleep(150L * (attempt + 1)) }
      }
    }
    return null
  }

  private fun resolveUrl(value: String, baseUrl: String): String {
    val raw = value.trim()
    if (raw.isBlank()) return ""
    return runCatching { URI(baseUrl).resolve(raw).toString() }.getOrDefault(raw)
  }

  private fun parseAttrList(attrString: String): Map<String, String> {
    val out = LinkedHashMap<String, String>()
    val regex = Regex("""([A-Z0-9-]+)=("[^"]*"|[^,]*)""")
    for (m in regex.findAll(attrString)) {
      out[m.groupValues[1]] = m.groupValues[2].trim('"')
    }
    return out
  }

  private fun parseMasterM3u8(text: String, baseUrl: String): List<VariantInfo> {
    val lines = text.replace("\r", "").split("\n").map { it.trim() }
    val variants = ArrayList<VariantInfo>()
    var i = 0
    while (i < lines.size) {
      val line = lines[i]
      if (!line.startsWith("#EXT-X-STREAM-INF:")) {
        i++
        continue
      }
      val attrs = parseAttrList(line.removePrefix("#EXT-X-STREAM-INF:"))
      var uri = ""
      var j = i + 1
      while (j < lines.size) {
        val next = lines[j]
        if (next.isNotBlank() && !next.startsWith("#")) {
          uri = resolveUrl(next, baseUrl)
          i = j
          break
        }
        j++
      }
      if (uri.isNotBlank()) {
        val bw = (attrs["BANDWIDTH"] ?: attrs["AVERAGE-BANDWIDTH"])?.toLongOrNull() ?: 0L
        val res = attrs["RESOLUTION"].orEmpty()
        val rm = Regex("""(\d+)x(\d+)""", RegexOption.IGNORE_CASE).find(res)
        val height = rm?.groupValues?.get(2)?.toIntOrNull() ?: 0
        variants.add(VariantInfo(uri, bw, height))
      }
      i++
    }
    return variants
  }

  private fun selectBestVariant(variants: List<VariantInfo>, quality: String): VariantInfo? {
    if (variants.isEmpty()) return null
    val q = quality.lowercase()
    val targetH = when {
      q.contains("2160") || q.contains("4k") -> 2160
      q.contains("1080") || q.contains("fhd") -> 1080
      q.contains("720") || q.contains("hd") -> 720
      q.contains("480") || q.contains("sd") -> 480
      q.contains("360") -> 360
      else -> 0
    }
    if (targetH > 0) {
      val exact = variants.filter { it.height == targetH }.sortedByDescending { it.bandwidth }
      if (exact.isNotEmpty()) return exact.first()
      val withH = variants.filter { it.height > 0 }
      if (withH.isNotEmpty()) {
        return withH.minWithOrNull(compareBy<VariantInfo> { abs(it.height - targetH) }.thenByDescending { it.bandwidth })
      }
    }
    return variants.sortedWith(compareByDescending<VariantInfo> { it.height }.thenByDescending { it.bandwidth }).firstOrNull()
  }

  private fun parseMediaM3u8(text: String, baseUrl: String): MediaPlaylist {
    val lines = text.replace("\r", "").split("\n").map { it.trim() }
    if (lines.none { it.startsWith("#EXTM3U") }) {
      return MediaPlaylist(false, "not_m3u8", null, emptyList())
    }
    var initUri: String? = null
    var encryptedMethod: String? = null
    var keyUri: String? = null
    var keyIvHex: String? = null
    var mediaSequence = 0L
    var nextRangeOffset = -1L
    var nextRangeLength = -1L
    var lastRangeEnd = 0L
    val segs = ArrayList<HlsSegment>()

    for (line in lines) {
      if (line.isBlank()) continue
      if (line.startsWith("#EXT-X-MEDIA-SEQUENCE:")) {
        mediaSequence = line.removePrefix("#EXT-X-MEDIA-SEQUENCE:").trim().toLongOrNull() ?: 0L
        continue
      }
      if (line.startsWith("#EXT-X-BYTERANGE:")) {
        val parts = line.removePrefix("#EXT-X-BYTERANGE:").trim().split("@")
        val len = parts.getOrNull(0)?.toLongOrNull() ?: -1L
        if (len > 0) {
          nextRangeLength = len
          nextRangeOffset = parts.getOrNull(1)?.toLongOrNull() ?: lastRangeEnd
          lastRangeEnd = nextRangeOffset + len
        }
        continue
      }
      if (line.startsWith("#EXT-X-KEY:")) {
        val attrs = parseAttrList(line.removePrefix("#EXT-X-KEY:"))
        val method = attrs["METHOD"]?.trim()?.uppercase().orEmpty()
        if (method.isBlank() || method == "NONE") {
          encryptedMethod = null; keyUri = null; keyIvHex = null
        } else {
          encryptedMethod = method
          keyUri = attrs["URI"]?.takeIf { it.isNotBlank() }?.let { resolveUrl(it, baseUrl) }
          keyIvHex = attrs["IV"]?.trim()?.takeIf { it.isNotBlank() }
        }
        continue
      }
      if (line.startsWith("#EXT-X-MAP:")) {
        val attrs = parseAttrList(line.removePrefix("#EXT-X-MAP:"))
        attrs["URI"]?.let { if (it.isNotBlank()) initUri = resolveUrl(it, baseUrl) }
        continue
      }
      if (line.startsWith("#")) continue
      val resolved = resolveUrl(line, baseUrl)
      if (resolved.isNotBlank()) {
        segs.add(HlsSegment(
          uri = resolved,
          sequence = mediaSequence + segs.size,
          byteRangeOffset = nextRangeOffset,
          byteRangeLength = nextRangeLength,
          keyUri = if (encryptedMethod == "AES-128") keyUri else null,
          keyIvHex = if (encryptedMethod == "AES-128") keyIvHex else null,
        ))
        nextRangeOffset = -1L; nextRangeLength = -1L
      }
    }

    if (encryptedMethod != null && encryptedMethod != "AES-128") {
      return MediaPlaylist(false, "encrypted_${encryptedMethod.lowercase()}", null, emptyList())
    }
    if (encryptedMethod == "AES-128" && segs.any { it.keyUri.isNullOrBlank() }) {
      return MediaPlaylist(false, "encrypted_aes-128_no_key", null, emptyList())
    }
    if (segs.isEmpty()) {
      return MediaPlaylist(false, "no_segments", null, emptyList())
    }
    return MediaPlaylist(true, "ok", initUri, segs)
  }

  private fun stripFakeImagePrefix(bytes: ByteArray): ByteArray {
    if (bytes.size < 376) return bytes
    if ((bytes[0].toInt() and 0xFF) == 0x47 && (bytes[188].toInt() and 0xFF) == 0x47) return bytes
    if (isIsoBmffHeader(bytes)) return bytes
    val limit = min(512, bytes.size - 189)
    for (i in 1..limit) {
      if ((bytes[i].toInt() and 0xFF) == 0x47 && (bytes[i + 188].toInt() and 0xFF) == 0x47) {
        if (i + 376 >= bytes.size || (bytes[i + 376].toInt() and 0xFF) == 0x47) {
          return bytes.copyOfRange(i, bytes.size)
        }
      }
    }
    return bytes
  }

  private fun readHeadBytes(file: File, maxBytes: Int): ByteArray {
    if (!file.exists() || !file.isFile) return ByteArray(0)
    val len = min(maxBytes.toLong(), file.length()).toInt()
    if (len <= 0) return ByteArray(0)
    val buf = ByteArray(len)
    FileInputStream(file).use { fis ->
      var read = 0
      while (read < len) {
        val n = fis.read(buf, read, len - read)
        if (n <= 0) break
        read += n
      }
      return if (read == len) buf else buf.copyOf(read)
    }
  }

  private fun isIsoBmffHeader(bytes: ByteArray): Boolean {
    if (bytes.size < 12) return false
    val box = String(bytes, 4, 4, Charsets.US_ASCII)
    return box in setOf("ftyp", "styp", "moov", "mdat", "wide", "free", "moof")
  }

  private fun isMpegTsHeader(bytes: ByteArray): Boolean {
    if (bytes.size < 188) return false
    if ((bytes[0].toInt() and 0xFF) != 0x47) return false
    if (bytes.size >= 189 && (bytes[188].toInt() and 0xFF) != 0x47) return false
    return true
  }

  private fun isMatroskaHeader(bytes: ByteArray): Boolean {
    return bytes.size >= 4 &&
      (bytes[0].toInt() and 0xFF) == 0x1a &&
      (bytes[1].toInt() and 0xFF) == 0x45 &&
      (bytes[2].toInt() and 0xFF) == 0xdf &&
      (bytes[3].toInt() and 0xFF) == 0xa3
  }

  private fun isKnownVideoHead(bytes: ByteArray): Boolean {
    if (bytes.size < 12) return true
    if (isIsoBmffHeader(bytes) || isMpegTsHeader(bytes) || isMatroskaHeader(bytes)) return true
    return bytes[0] == 'I'.code.toByte() && bytes[1] == 'D'.code.toByte() && bytes[2] == '3'.code.toByte()
  }

  private fun looksLikeErrorText(bytes: ByteArray): Boolean {
    if (bytes.size < 4) return false
    val lim = min(96, bytes.size)
    val head = String(bytes, 0, lim, Charsets.US_ASCII).trimStart().lowercase()
    return head.startsWith("<!doctype") ||
      head.startsWith("<html") ||
      head.startsWith("<head") ||
      head.startsWith("<body") ||
      head.startsWith("<?xml") ||
      head.startsWith("{\"error\"") ||
      head.startsWith("{\"message\"") ||
      head.startsWith("403 forbidden") ||
      head.startsWith("404 not found") ||
      head.startsWith("access denied") ||
      head.startsWith("#extm3u")
  }

  private fun parseJsonMap(raw: String): Map<String, String> {
    val out = LinkedHashMap<String, String>()
    runCatching {
      val json = JSONObject(raw.ifBlank { "{}" })
      val keys = json.keys()
      while (keys.hasNext()) {
        val k = keys.next()
        val v = json.optString(k).trim()
        if (k.isNotBlank() && v.isNotBlank()) out[k] = v
      }
    }
    return out
  }

  private fun parseCandidates(raw: String): List<HlsCandidate> {
    val out = ArrayList<HlsCandidate>()
    runCatching {
      val arr = JSONArray(raw.ifBlank { "[]" })
      for (i in 0 until arr.length()) {
        val obj = arr.optJSONObject(i) ?: continue
        val url = obj.optString("url").trim()
        if (url.isBlank()) continue
        val mode = obj.optString("mode", "vps-hls-proxy").trim()
        val hdrObj = obj.optJSONObject("headers")
        val hdrs = LinkedHashMap<String, String>()
        if (hdrObj != null) {
          val keys = hdrObj.keys()
          while (keys.hasNext()) {
            val k = keys.next()
            val v = hdrObj.optString(k).trim()
            if (k.isNotBlank() && v.isNotBlank()) hdrs[k] = v
          }
        }
        out.add(HlsCandidate(url, mode, hdrs))
      }
    }
    return out
  }
}
