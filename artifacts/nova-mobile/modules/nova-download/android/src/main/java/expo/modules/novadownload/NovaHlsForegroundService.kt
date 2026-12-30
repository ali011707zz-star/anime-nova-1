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
    // main thread (ANR REACT-NATIVE-1A) and must not repeat per start.
    private val channelEnsured = AtomicBoolean(false)
    private val channelEnsureStarted = AtomicBoolean(false)
    private val notificationExecutor = Executors.newSingleThreadExecutor { runnable ->
      Thread(runnable, "NovaDownloadNotifications").apply { isDaemon = true }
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
    ensureChannelSync()
    startInForeground(buildNotification("جاري تجهيز التنزيل...", "", 0, true))
  }

  /**
   * Android 8+ throws fatal RemoteServiceException if startForeground() is
   * called with a channel that has not yet been created. Fast-path returns
   * immediately when SharedPreferences confirms the channel already exists
   * (zero Binder IPC on subsequent runs); on a fresh install it creates the
   * channel synchronously once before startForeground().
   */
  private fun ensureChannelSync() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || channelEnsured.get()) return
    val ok = runCatching {
      val appCtx = applicationContext
      val prefs = appCtx.getSharedPreferences("nova_download_notifications", Context.MODE_PRIVATE)
      val nm = appCtx.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
        ?: error("NotificationManager unavailable")
      if (!prefs.getBoolean("channel_$CHANNEL_ID", false)) {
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
      channelEnsureStarted.set(true)
    } else {
      ensureChannelAsync()
    }
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    ensureChannelAsync()
    // Process restart / sticky restart: resume every unfinished native job
    // from its persisted record; partial segments/chunks are kept.
    runCatching { NovaHlsEngine.resumePending(applicationContext) }
    runCatching { NovaMp4Engine.resumePending(applicationContext) }
    refreshNotification(force = true)
    return START_STICKY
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
        val prefs = appCtx.getSharedPreferences("nova_download_notifications", Context.MODE_PRIVATE)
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
    val active = NovaHlsEngine.getActiveSummaries(this) + NovaMp4Engine.getActiveSummaries(this)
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
      .connectionPool(ConnectionPool(32, 90L, TimeUnit.SECONDS))
      .dispatcher(Dispatcher().apply {
        maxRequests = 96
        maxRequestsPerHost = 24
      })
      .connectTimeout(7L, TimeUnit.SECONDS)
      .readTimeout(15L, TimeUnit.SECONDS)
      .writeTimeout(12L, TimeUnit.SECONDS)
      .callTimeout(25L, TimeUnit.SECONDS)
      .followRedirects(true)
      .followSslRedirects(true)
      .retryOnConnectionFailure(true)
      .build()
  }

  private val manifestClient: OkHttpClient by lazy {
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
    val bytesWritten = AtomicLong(0L)
    val inflightBytes = AtomicLong(0L)
    @Volatile var lastRecordAt: Long = 0L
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

    // Already running for this episode: pressing download again must not
    // restart/duplicate the job; the running one keeps its progress.
    val existingCtrl = controls[safeId]
    if (existingCtrl != null && existingCtrl.running &&
      !existingCtrl.paused.get() && !existingCtrl.cancelled.get()
    ) {
      NovaHlsForegroundService.ensureRunning(ctx)
      return true
    }
    // Stop any paused/stale job for this id WITHOUT deleting segments.
    controls.remove(safeId)?.let { ctrl ->
      ctrl.cancelled.set(true)
      ctrl.abortInflight()
    }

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
    val runningCtrl = controls[safeId]
    if (runningCtrl != null && runningCtrl.running &&
      !runningCtrl.paused.get() && !runningCtrl.cancelled.get()
    ) {
      return true
    }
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
      val bytesWritten = if (ctrl != null && status == "running") max(rec.optLong("bytesWritten", 0L), ctrl.bytesWritten.get() + ctrl.inflightBytes.get()) else rec.optLong("bytesWritten", 0L)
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
          bytesWritten = ctrl?.let { it.bytesWritten.get() + it.inflightBytes.get() } ?: rec.optLong("bytesWritten", 0L),
          segmentsDone = ctrl?.segmentsDone?.get() ?: rec.optInt("segmentsDone", 0),
          segmentsTotal = ctrl?.segmentsTotal?.get() ?: rec.optInt("segmentsTotal", 0),
        )
      )
    }
    return out
  }

  /** Resume every unfinished job (boot, package replaced, service restart). */
  fun resumePending(ctx: Context) {
    for ((k, v) in prefs(ctx).all) {
      if (!k.startsWith("hls:") || v !is String) continue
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
    val vpsHeaders = LinkedHashMap(parseJsonMap(rec.optString("vpsHeadersJson", "{}")))
    val candidates = parseCandidates(rec.optString("candidatesJson", "[]"))
    val wsDir = workspaceDir(ctx, appId)
    val segsDir = File(wsDir, "segments")
    if (!segsDir.exists()) segsDir.mkdirs()

    var sawUnsupportedPlaylist = false
    var lastErrorMsg = "تعذر تنزيل مقاطع البث لهذا السيرفر. جرّب سيرفراً آخر."

    // Up to 4 rounds: each round re-fetches manifests so expired signed
    // segment URLs are replaced, while cached segments are always kept.
    for (round in 0 until 4) {
      if (round >= 1 && ctrl.segmentsDone.get() == 0) break
      if (round > 0) {
        runCatching { Thread.sleep(minOf(5000L, 700L shl round)) }
      }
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
            lastErrorMsg = "بث هذا السيرفر محمي بتشفير لا يمكن تنزيله. جرّب سيرفراً آخر."
          } else if (ctrl.lastErrorAr.isNotBlank()) {
            lastErrorMsg = ctrl.lastErrorAr
          }
        } catch (e: Exception) {
          if (ctrl.cancelled.get() || ctrl.paused.get()) return
          lastErrorMsg = ctrl.lastErrorAr.ifBlank { e.message?.take(140) ?: lastErrorMsg }
        }
      }
      if (sawUnsupportedPlaylist) break
    }

    if (ctrl.cancelled.get() || ctrl.paused.get()) return
    updateRecord(ctx, appId) {
      it.put("status", "failed")
      it.put("reasonCode", if (sawUnsupportedPlaylist) "fallback_mp4" else "hls_failed")
      it.put("reasonMessage", lastErrorMsg)
    }
    // Keep workspace segments so a later resume continues, never from zero.
  }

  private enum class CandidateOutcome { COMPLETED, INTERRUPTED, FAILED, UNSUPPORTED_PLAYLIST }
  private data class HlsCandidate(val url: String, val mode: String, val headers: Map<String, String>)
  private data class VariantInfo(val uri: String, val bandwidth: Long, val height: Int)
  private data class HlsSeg(
    val uri: String,
    val byteOffset: Long = -1L,
    val byteLength: Long = -1L,
    val keyUri: String? = null,
    val keyIvHex: String? = null,
    val sequence: Long = 0L,
  )
  private data class MediaPlaylist(
    val supported: Boolean,
    val reason: String,
    val initUri: String?,
    val segments: List<HlsSeg>,
    val initByteOffset: Long = -1L,
    val initByteLength: Long = -1L,
    val totalDurationSec: Double = 0.0,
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

    val hasSeparateAudio = playlistText.lineSequence().any { raw ->
      val t = raw.trim()
      t.startsWith("#EXT-X-MEDIA:") && t.contains("TYPE=AUDIO", ignoreCase = true) &&
        t.contains("URI=\"", ignoreCase = true)
    }
    val variantNamesAudioGroup = playlistText.lineSequence().any { raw ->
      val t = raw.trim()
      t.startsWith("#EXT-X-STREAM-INF:") && t.contains("AUDIO=\"", ignoreCase = true) &&
        !Regex("mp4a|ac-3|ec-3|opus", RegexOption.IGNORE_CASE).containsMatchIn(t)
    }
    if (hasSeparateAudio && variantNamesAudioGroup) {
      return CandidateOutcome.UNSUPPORTED_PLAYLIST
    }

    var media = parseMediaM3u8(playlistText, playlistUrl)
    var variantBandwidth = 0L
    val variants = parseMasterM3u8(playlistText, playlistUrl)
    if (variants.isNotEmpty()) {
      var found = false
      var sawEncrypted = false
      for (variant in rankVariants(variants, quality)) {
        if (ctrl.cancelled.get() || ctrl.paused.get()) return CandidateOutcome.INTERRUPTED
        val varRes = fetchManifest(ctrl, variant.uri, cand.headers, vpsBaseUrl, vpsHeaders) ?: continue
        val parsed = parseMediaM3u8(varRes.text, variant.uri)
        if (!parsed.supported || parsed.segments.isEmpty()) {
          if (parsed.reason.startsWith("encrypted_")) sawEncrypted = true
          continue
        }
        playlistUrl = variant.uri
        playlistText = varRes.text
        media = parsed
        variantBandwidth = variant.bandwidth
        if (!varRes.directSegsConfirmed) directSegsConfirmed = false
        if (varRes.segReferer.isNotBlank()) segReferer = varRes.segReferer
        found = true
        break
      }
      if (!found) {
        return if (sawEncrypted) CandidateOutcome.UNSUPPORTED_PLAYLIST else CandidateOutcome.FAILED
      }
    }

    if (!media.supported) {
      return if (media.reason.startsWith("encrypted_")) {
        CandidateOutcome.UNSUPPORTED_PLAYLIST
      } else {
        CandidateOutcome.FAILED
      }
    }
    if (media.segments.isEmpty()) return CandidateOutcome.FAILED

    // Free-space gate before burning bandwidth: estimate from variant
    // bitrate x duration when known, else require a sane minimum.
    val estimatedBytes = if (variantBandwidth > 0 && media.totalDurationSec > 0) {
      (variantBandwidth / 8.0 * media.totalDurationSec).toLong()
    } else 0L
    val usable = runCatching { wsDir.usableSpace }.getOrDefault(Long.MAX_VALUE)
    if ((estimatedBytes > 0 && usable < estimatedBytes + 64L * 1024 * 1024) ||
      (estimatedBytes == 0L && usable < 256L * 1024 * 1024)
    ) {
      ctrl.lastErrorAr = "مساحة التخزين غير كافية لتنزيل هذه الحلقة. حرّر مساحة ثم أعد المحاولة."
      return CandidateOutcome.FAILED
    }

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
    val signature = "$total:${media.totalDurationSec.toInt()}:${if (media.initUri.isNullOrBlank()) 0 else 1}"
    val existingState = runCatching { JSONObject(stateFile.readText()) }.getOrNull()
    val savedSignature = existingState?.optString("signature").orEmpty()
    val savedCount = savedSignature.split(":").firstOrNull()?.toIntOrNull() ?: -1
    val shapeClose = savedSignature == signature ||
      (savedCount > 0 && abs(savedCount - total) <= 2)
    if (!shapeClose) {
      segsDir.listFiles()?.forEach { runCatching { it.delete() } }
      File(wsDir, "init.bin").delete()
    }
    stateFile.writeText(JSONObject().put("signature", signature).toString())

    if (ctrl.cancelled.get() || ctrl.paused.get()) return CandidateOutcome.INTERRUPTED

    // Download init segment if present
    val initFile = File(wsDir, "init.bin")
    var initBytesLong = if (initFile.exists() && initFile.length() > 0L) initFile.length() else 0L
    if (!media.initUri.isNullOrBlank() && initBytesLong == 0L) {
      val initBytes = fetchBytesWithRetry(
        ctrl, media.initUri, segExtraHeaders, vpsBaseUrl, vpsHeaders,
        byteOffset = media.initByteOffset, byteLength = media.initByteLength,
        expectInit = true,
      )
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
      val pool = Executors.newFixedThreadPool(concurrency)
      val latch = CountDownLatch(concurrency)
      val nextPos = AtomicInteger(0)
      val workerFailed = AtomicBoolean(false)
      val consecutiveInitFails = AtomicInteger(0)
      val abortCandidate = AtomicBoolean(false)
      val hasInit = !media.initUri.isNullOrBlank()
      try {
        for (w in 0 until concurrency) {
          pool.execute {
            try {
              while (!ctrl.cancelled.get() && !ctrl.paused.get() && !abortCandidate.get()) {
                val pos = nextPos.getAndIncrement()
                if (pos >= pendingIndices.size) break
                val segIdx = pendingIndices[pos]
                val seg = media.segments[segIdx]
                var segNetworkBytes = 0L
                val rawBytes = try {
                  fetchBytesWithRetry(
                    ctrl, seg.uri, segExtraHeaders, vpsBaseUrl, vpsHeaders,
                    byteOffset = seg.byteOffset, byteLength = seg.byteLength,
                    keyUri = seg.keyUri, keyIvHex = seg.keyIvHex, sequence = seg.sequence,
                    maxAttempts = if (ctrl.segmentsDone.get() > 0) 6 else 2,
                    onBytes = { delta ->
                      segNetworkBytes += delta
                      ctrl.inflightBytes.addAndGet(delta)
                      val nowMs = System.currentTimeMillis()
                      if (nowMs - ctrl.lastRecordAt >= 500L) {
                        ctrl.lastRecordAt = nowMs
                        updateRecord(ctx, appId) {
                          it.put("bytesWritten", ctrl.bytesWritten.get() + ctrl.inflightBytes.get())
                          it.put("segmentsDone", ctrl.segmentsDone.get())
                          it.put("totalBytes", ctrl.totalBytes.get())
                        }
                        NovaHlsForegroundService.onJobsChanged()
                      }
                    },
                  )
                } finally {
                  ctrl.inflightBytes.addAndGet(-segNetworkBytes)
                }
                if (rawBytes == null) {
                  // One dead segment after progress started must not cancel siblings;
                  // however if 0 segments ever succeeded and 3 consecutive attempts
                  // fail, abort this dead candidate right away instead of hanging.
                  if (!ctrl.cancelled.get() && !ctrl.paused.get()) {
                    workerFailed.set(true)
                    if (ctrl.segmentsDone.get() == 0 && consecutiveInitFails.incrementAndGet() >= 3) {
                      abortCandidate.set(true)
                      ctrl.abortInflight()
                      break
                    }
                  }
                  continue
                }
                consecutiveInitFails.set(0)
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
                val nowRec = System.currentTimeMillis()
                if (doneNow >= total || nowRec - ctrl.lastRecordAt >= 350L) {
                  ctrl.lastRecordAt = nowRec
                  updateRecord(ctx, appId) {
                    it.put("segmentsDone", doneNow)
                    it.put("bytesWritten", bytesNow)
                    it.put("totalBytes", estTotal)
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
      }

      if (ctrl.cancelled.get() || ctrl.paused.get()) return CandidateOutcome.INTERRUPTED
      if (workerFailed.get()) {
        // Keep every downloaded segment: next candidate / resume reuses them
        // (signature guards against a different playlist shape).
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
    val mergeBytes = ctrl.bytesWritten.get()
    val usableForMerge = runCatching { targetFile.parentFile?.usableSpace ?: Long.MAX_VALUE }
      .getOrDefault(Long.MAX_VALUE)
    if (mergeBytes > 0 && usableForMerge < mergeBytes + 32L * 1024 * 1024) {
      ctrl.lastErrorAr = "مساحة التخزين غير كافية لإنهاء حفظ الحلقة. حرّر مساحة ثم أعد المحاولة."
      return CandidateOutcome.FAILED
    }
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
            "x-nova-client", "x-nova-package", "x-nova-version",
            "x-nova-cert", "x-nova-tamper", "x-nova-direct-mode", "authorization"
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
    attempt: Int = 0,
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
    val call = manifestClient.newCall(reqBuilder.build())
    ctrl.activeCalls.add(call)
    return try {
      call.execute().use { resp ->
        if (!resp.isSuccessful) {
          val code = resp.code
          if ((code == 401 || code == 403) && attempt == 0 &&
            isFirstPartyUrl(url, vpsBaseUrl) &&
            vpsHeaders is LinkedHashMap<String, String> &&
            NovaMp4Engine.refreshVpsTokens(vpsBaseUrl, vpsHeaders)
          ) {
            return fetchManifest(ctrl, url, extraHeaders, vpsBaseUrl, vpsHeaders, attempt + 1)
          }
          if (code == 401 || code == 403 || code == 404 || code == 410) {
            ctrl.lastErrorAr = "انتهت صلاحية روابط البث أو رفضها السيرفر. جرّب سيرفراً آخر."
            return null
          }
          if (attempt < 1 && !ctrl.cancelled.get() && !ctrl.paused.get()) {
            val retryAfter = resp.header("Retry-After")?.toLongOrNull() ?: 0L
            runCatching {
              Thread.sleep(maxOf(400L, minOf(retryAfter * 1000L, 3000L)))
            }
            return fetchManifest(ctrl, url, extraHeaders, vpsBaseUrl, vpsHeaders, attempt + 1)
          }
          ctrl.lastErrorAr = "تعذر جلب قائمة البث من السيرفر (HTTP $code)."
          return null
        }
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
      if (attempt < 1 && !ctrl.cancelled.get() && !ctrl.paused.get()) {
        runCatching { Thread.sleep(400L) }
        return fetchManifest(ctrl, url, extraHeaders, vpsBaseUrl, vpsHeaders, attempt + 1)
      }
      null
    } finally {
      ctrl.activeCalls.remove(call)
    }
  }

  private val hlsKeyCache = ConcurrentHashMap<String, ByteArray>()

  private fun fetchHlsKey(
    ctrl: JobControl,
    keyUri: String,
    extraHeaders: Map<String, String>,
    vpsBaseUrl: String,
    vpsHeaders: Map<String, String>,
  ): ByteArray? {
    hlsKeyCache[keyUri]?.let { return it }
    val hdrs = buildRequestHeaders(keyUri, extraHeaders, vpsBaseUrl, vpsHeaders, "*/*")
    val reqBuilder = Request.Builder().url(keyUri).get()
    hdrs.forEach { (k, v) -> reqBuilder.header(k, v) }
    val call = client.newCall(reqBuilder.build())
    ctrl.activeCalls.add(call)
    return try {
      call.execute().use { resp ->
        if (!resp.isSuccessful) return null
        val bytes = resp.body?.bytes()
        if (bytes == null || bytes.size != 16) return null
        if (hlsKeyCache.size > 32) hlsKeyCache.clear()
        hlsKeyCache[keyUri] = bytes
        bytes
      }
    } catch (_: Exception) {
      null
    } finally {
      ctrl.activeCalls.remove(call)
    }
  }

  private fun decryptAes128Cbc(data: ByteArray, key: ByteArray, ivHex: String?, sequence: Long): ByteArray? {
    return runCatching {
      val iv = ByteArray(16)
      if (!ivHex.isNullOrBlank()) {
        val clean = ivHex.padStart(32, '0').takeLast(32)
        for (i in 0 until 16) {
          iv[i] = clean.substring(i * 2, i * 2 + 2).toInt(16).toByte()
        }
      } else {
        var seq = sequence
        for (i in 15 downTo 0) {
          if (seq <= 0) break
          iv[i] = (seq and 0xff).toByte()
          seq = seq shr 8
        }
      }
      val cipher = Cipher.getInstance("AES/CBC/PKCS5Padding")
      cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), IvParameterSpec(iv))
      cipher.doFinal(data)
    }.getOrNull()
  }

  private fun fetchBytesWithRetry(
    ctrl: JobControl,
    url: String,
    extraHeaders: Map<String, String>,
    vpsBaseUrl: String,
    vpsHeaders: Map<String, String>,
    byteOffset: Long = -1L,
    byteLength: Long = -1L,
    keyUri: String? = null,
    keyIvHex: String? = null,
    sequence: Long = 0L,
    expectInit: Boolean = false,
    maxAttempts: Int = 6,
    onBytes: ((Long) -> Unit)? = null,
  ): ByteArray? {
    var refreshedTokens = false
    val boundedAttempts = max(1, maxAttempts)
    for (attempt in 0 until boundedAttempts) {
      if (ctrl.cancelled.get() || ctrl.paused.get()) return null
      val hdrs = buildRequestHeaders(url, extraHeaders, vpsBaseUrl, vpsHeaders, "*/*")
      val reqBuilder = Request.Builder().url(url).get()
      hdrs.forEach { (k, v) -> reqBuilder.header(k, v) }
      if (byteOffset >= 0 && byteLength > 0) {
        reqBuilder.header("Range", "bytes=$byteOffset-${byteOffset + byteLength - 1}")
      }
      val call = client.newCall(reqBuilder.build())
      ctrl.activeCalls.add(call)
      var retryAfterSec = 0L
      try {
        call.execute().use { resp ->
          if (resp.isSuccessful) {
            val declared = resp.body?.contentLength() ?: -1L
            if (declared > 96L * 1024 * 1024) {
              ctrl.lastErrorAr = "مقطع البث كبير بشكل غير طبيعي لهذا السيرفر."
              return null
            }
            var bytes: ByteArray? = resp.body?.byteStream()?.use { input ->
              val out = java.io.ByteArrayOutputStream()
              val buf = ByteArray(128 * 1024)
              var received = 0L
              try {
                while (true) {
                  val n = input.read(buf)
                  if (n <= 0) break
                  out.write(buf, 0, n)
                  received += n
                  onBytes?.invoke(n.toLong())
                }
              } catch (e: Exception) {
                if (received > 0) onBytes?.invoke(-received)
                throw e
              }
              out.toByteArray()
            }
            if (bytes != null && bytes.isNotEmpty()) {
              if (byteOffset >= 0 && byteLength > 0) {
                bytes = when {
                  resp.code == 206 -> {
                    val cr = resp.header("Content-Range").orEmpty()
                    val startOk = cr.isBlank() ||
                      cr.startsWith("bytes $byteOffset-")
                    if (!startOk) {
                      ctrl.lastErrorAr = "أعاد السيرفر نطاق بيانات غير صحيح."
                      return null
                    }
                    if (bytes.size > byteLength) bytes.copyOf(byteLength.toInt()) else bytes
                  }
                  bytes.size >= byteOffset + byteLength ->
                    bytes.copyOfRange(byteOffset.toInt(), (byteOffset + byteLength).toInt())
                  else -> {
                    ctrl.lastErrorAr = "هذا السيرفر لا يدعم تنزيل مقاطع البث المطلوبة."
                    return null
                  }
                }
              }
              if (!keyUri.isNullOrBlank()) {
                val key = fetchHlsKey(ctrl, keyUri, extraHeaders, vpsBaseUrl, vpsHeaders)
                if (key == null) {
                  ctrl.lastErrorAr = "تعذر جلب مفتاح فك تشفير البث لهذا السيرفر."
                  return null
                }
                val decrypted = decryptAes128Cbc(bytes, key, keyIvHex, sequence)
                if (decrypted == null || decrypted.isEmpty()) {
                  ctrl.lastErrorAr = "تعذر فك تشفير مقاطع البث لهذا السيرفر."
                  return null
                }
                bytes = decrypted
              }
              // Never write an HTML/JSON/playlist error body as a segment.
              if (looksLikeErrorText(bytes) || (bytes.size < 188 && !expectInit)) {
                ctrl.lastErrorAr = "أعاد السيرفر صفحة خطأ بدلاً من مقطع البث. جرّب سيرفراً آخر."
                return null
              }
              return bytes
            }
          } else {
            val code = resp.code
            if ((code == 401 || code == 403) && !refreshedTokens &&
              isFirstPartyUrl(url, vpsBaseUrl) &&
              vpsHeaders is LinkedHashMap<String, String> &&
              NovaMp4Engine.refreshVpsTokens(vpsBaseUrl, vpsHeaders)
            ) {
              // Stale first-party token: renewed natively, retry this segment.
              refreshedTokens = true
              ctrl.lastErrorAr = "تم تجديد جلسة التنزيل، تتم إعادة المحاولة…"
            } else if (code == 401 || code == 403 || code == 404 || code == 410) {
              // Expired signed URL / phone rejected: re-resolve, don't retry.
              ctrl.lastErrorAr = "انتهت صلاحية روابط البث أو رفضها السيرفر، تتم إعادة جلب روابط جديدة…"
              return null
            }
            if (code in 400..499 && code != 429) {
              ctrl.lastErrorAr = "رفض السيرفر طلب التنزيل (HTTP $code). جرّب سيرفراً آخر."
              return null
            }
            retryAfterSec = resp.header("Retry-After")?.toLongOrNull() ?: 0L
            ctrl.lastErrorAr = "السيرفر مشغول مؤقتاً، تتم إعادة المحاولة…"
          }
        }
      } catch (_: Exception) {
        if (ctrl.cancelled.get() || ctrl.paused.get()) return null
        ctrl.lastErrorAr = "انقطع الاتصال أثناء التنزيل، تتم إعادة المحاولة دون فقدان التقدم…"
      } finally {
        ctrl.activeCalls.remove(call)
      }
      if (attempt < 7 && !ctrl.cancelled.get() && !ctrl.paused.get()) {
        runCatching {
          Thread.sleep(
            maxOf(minOf(6000L, 300L shl min(attempt, 4)), minOf(retryAfterSec * 1000L, 30000L))
          )
        }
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

  private fun rankVariants(variants: List<VariantInfo>, quality: String): List<VariantInfo> {
    if (variants.isEmpty()) return emptyList()
    val q = quality.lowercase()
    val targetH = when {
      q.contains("2160") || q.contains("4k") -> 2160
      q.contains("1080") || q.contains("fhd") -> 1080
      q.contains("720") || q.contains("hd") -> 720
      q.contains("480") || q.contains("sd") -> 480
      q.contains("360") -> 360
      else -> 0
    }
    return variants.sortedWith { a, b ->
      if (targetH > 0 && (a.height > 0 || b.height > 0)) {
        val da = if (a.height > 0) abs(a.height - targetH) else 99999
        val db = if (b.height > 0) abs(b.height - targetH) else 99999
        if (da != db) da - db else (b.bandwidth - a.bandwidth).toInt()
      } else if (b.height != a.height) {
        b.height - a.height
      } else {
        (b.bandwidth - a.bandwidth).toInt()
      }
    }
  }

  private fun parseMediaM3u8(text: String, baseUrl: String): MediaPlaylist {
    val lines = text.replace("\r", "").split("\n").map { it.trim() }
    if (lines.none { it.startsWith("#EXTM3U") }) {
      return MediaPlaylist(false, "not_m3u8", null, emptyList())
    }
    var initUri: String? = null
    var initByteOffset = -1L
    var initByteLength = -1L
    var unsupportedMethod: String? = null
    var currentKeyUri: String? = null
    var currentKeyIv: String? = null
    var mediaSequence = 0L
    var nextDuration = 0.0
    var totalDuration = 0.0
    var pendingRangeLength = -1L
    var pendingRangeOffset = -1L
    val lastByteEndByUri = HashMap<String, Long>()
    val segs = ArrayList<HlsSeg>()

    fun parseByteRange(raw: String): Pair<Long, Long>? {
      val m = Regex("""^(\d+)(?:@(\d+))?$""").find(raw.trim()) ?: return null
      val len = m.groupValues[1].toLongOrNull() ?: return null
      val off = m.groupValues[2].toLongOrNull() ?: -1L
      return len to off
    }

    for (line in lines) {
      if (line.isBlank()) continue
      when {
        line.startsWith("#EXT-X-MEDIA-SEQUENCE:") -> {
          mediaSequence = line.removePrefix("#EXT-X-MEDIA-SEQUENCE:").trim().toLongOrNull() ?: 0L
        }
        line.startsWith("#EXT-X-BYTERANGE:") -> {
          val br = parseByteRange(line.removePrefix("#EXT-X-BYTERANGE:"))
          if (br != null) {
            pendingRangeLength = br.first
            pendingRangeOffset = br.second
          }
        }
        line.startsWith("#EXT-X-KEY:") -> {
          val attrs = parseAttrList(line.removePrefix("#EXT-X-KEY:"))
          val method = attrs["METHOD"]?.trim()?.uppercase().orEmpty()
          when {
            method.isBlank() || method == "NONE" -> {
              currentKeyUri = null
              currentKeyIv = null
            }
            method == "AES-128" && !attrs["URI"].isNullOrBlank() -> {
              val keyFormat = (attrs["KEYFORMAT"] ?: "identity").lowercase()
              if (keyFormat != "identity") {
                unsupportedMethod = method
              } else {
                currentKeyUri = resolveUrl(attrs["URI"]!!, baseUrl)
                currentKeyIv = attrs["IV"]?.removePrefix("0x")?.removePrefix("0X")
              }
            }
            else -> unsupportedMethod = method
          }
        }
        line.startsWith("#EXT-X-MAP:") -> {
          val attrs = parseAttrList(line.removePrefix("#EXT-X-MAP:"))
          attrs["URI"]?.let { if (it.isNotBlank()) initUri = resolveUrl(it, baseUrl) }
          attrs["BYTERANGE"]?.let { raw ->
            val br = parseByteRange(raw)
            if (br != null) {
              initByteLength = br.first
              initByteOffset = if (br.second >= 0) br.second else 0L
            }
          }
        }
        line.startsWith("#EXTINF:") -> {
          nextDuration = line.removePrefix("#EXTINF:").split(",")[0].toDoubleOrNull() ?: 0.0
        }
        line.startsWith("#") -> Unit
        else -> {
          val resolved = resolveUrl(line, baseUrl)
          if (resolved.isNotBlank()) {
            var byteOffset = -1L
            var byteLength = -1L
            if (pendingRangeLength > 0) {
              byteLength = pendingRangeLength
              byteOffset = if (pendingRangeOffset >= 0) pendingRangeOffset
                else (lastByteEndByUri[resolved] ?: 0L)
              lastByteEndByUri[resolved] = byteOffset + byteLength
              pendingRangeLength = -1L
              pendingRangeOffset = -1L
            }
            segs.add(
              HlsSeg(
                uri = resolved,
                byteOffset = byteOffset,
                byteLength = byteLength,
                keyUri = currentKeyUri,
                keyIvHex = currentKeyIv,
                sequence = mediaSequence + segs.size,
              )
            )
            totalDuration += nextDuration
            nextDuration = 0.0
          }
        }
      }
    }

    if (unsupportedMethod != null) {
      return MediaPlaylist(
        false,
        "encrypted_${unsupportedMethod.lowercase().replace("-", "_")}",
        null, emptyList(), totalDurationSec = totalDuration,
      )
    }
    if (segs.isEmpty()) {
      return MediaPlaylist(false, "no_segments", null, emptyList())
    }
    return MediaPlaylist(
      true, "ok", initUri, segs,
      initByteOffset = initByteOffset,
      initByteLength = initByteLength,
      totalDurationSec = totalDuration,
    )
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
