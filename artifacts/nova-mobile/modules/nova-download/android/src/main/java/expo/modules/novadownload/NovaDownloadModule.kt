package expo.modules.novadownload

import android.app.DownloadManager
import android.content.Context
import android.database.Cursor
import android.content.Intent
import android.net.Uri
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import java.security.MessageDigest
import java.io.File
import android.os.Environment
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import org.json.JSONObject

/**
 * Android DownloadManager bridge.
 *
 * Unlike a JS DownloadResumable, DownloadManager owns the network request
 * after the app process is suspended or killed. The small metadata record is
 * kept in private app preferences so the React Native layer can rebuild its
 * download list on the next launch.
 */
class NovaDownloadModule : Module() {
  private val preferencesName = "nova_background_downloads"

  private fun appContext(): Context =
    appContext.reactContext ?: throw IllegalStateException("NovaDownload is not attached")

  private fun manager(): DownloadManager =
    appContext().getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager

  private fun prefs() =
    appContext().getSharedPreferences(preferencesName, Context.MODE_PRIVATE)

  private fun preferenceKey(appId: String): String = "job:$appId"

  override fun definition() = ModuleDefinition {
    Name("NovaDownload")

    AsyncFunction("enqueue") {
      appId: String,
      url: String,
      fileName: String,
      title: String,
      description: String,
      headersJson: String,
      metadataJson: String,
      ->
      val safeAppId = appId.trim().take(180)
      val safeFileName = fileName
        .substringAfterLast('/')
        .substringAfterLast('\\')
        .replace(Regex("[^A-Za-z0-9._-]"), "_")
        .ifBlank { "nova-download.mp4" }

      // Same logical episode already queued/running in the OS: return the
      // existing job instead of cancelling it and creating a second one
      // (which produced duplicate "completed" notifications).
      val existingRaw = prefs().getString(preferenceKey(safeAppId), null)
      if (existingRaw != null) {
        val existing = runCatching { JSONObject(existingRaw) }.getOrNull()
        val existingJobId = existing?.optLong("jobId", -1L) ?: -1L
        if (existing != null && existingJobId > 0) {
          val rec = queryRecord(existing, existingJobId)
          val st = rec["status"] as? String
          if (st == "pending" || st == "running" || st == "paused") {
            return@AsyncFunction mapOf(
              "jobId" to existingJobId,
              "localPath" to existing.optString("localPath"),
            )
          }
        }
      }
      removeStoredJob(safeAppId, cancel = true)

      val destination = appContext()
        .getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS)
        ?: throw IllegalStateException("External downloads directory unavailable")
      if (!destination.exists() && !destination.mkdirs()) {
        throw IllegalStateException("Cannot create downloads directory")
      }

      runCatching { destination.resolve(safeFileName).delete() }
      val request = DownloadManager.Request(Uri.parse(url))
        .setTitle(title.take(120))
        .setDescription(description.take(240))
        .setMimeType("video/mp4")
        // No OS "completed" notification: Android announces success even for
        // a tiny protection-page file. The app validates the file on disk
        // first and only then notifies completion itself.
        .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE)
        .setAllowedOverMetered(true)
        .setAllowedOverRoaming(true)
        .setDestinationInExternalFilesDir(
          appContext(),
          Environment.DIRECTORY_DOWNLOADS,
          safeFileName,
        )

      parseObject(headersJson).forEach { (key, value) ->
        // DownloadManager owns these headers; forwarding hop-by-hop headers
        // can make its retry/Range handling fail on some Android versions.
        if (
          key.isNotBlank() &&
          value.isNotBlank() &&
          !key.equals("host", ignoreCase = true) &&
          !key.equals("content-length", ignoreCase = true)
        ) {
          request.addRequestHeader(key, value)
        }
      }

      val jobId = manager().enqueue(request)
      val localPath = Uri.fromFile(destination.resolve(safeFileName)).toString()
      val record = JSONObject()
        .put("appId", safeAppId)
        .put("jobId", jobId)
        .put("localPath", localPath)
        .put("metadataJson", metadataJson)
      prefs().edit().putString(preferenceKey(safeAppId), record.toString()).apply()

      mapOf(
        "jobId" to jobId,
        "localPath" to localPath,
      )
    }

    AsyncFunction("list") {
      prefs().all.keys
        .filter { it.startsWith("job:") }
        .mapNotNull { key ->
          val raw = prefs().getString(key, null) ?: return@mapNotNull null
          val record = runCatching { JSONObject(raw) }.getOrNull() ?: return@mapNotNull null
          val jobId = record.optLong("jobId", -1L)
          if (jobId <= 0) return@mapNotNull null
          queryRecord(record, jobId)
        }
    }

    AsyncFunction("remove") { appId: String ->
      removeStoredJob(appId.trim().take(180), cancel = true)
    }

    AsyncFunction("forget") { appId: String ->
      removeStoredJob(appId.trim().take(180), cancel = false)
    }


    AsyncFunction("openInAdm") { url: String, fileName: String ->
      val cleanUrl = url.trim()
      if (!cleanUrl.startsWith("http://") && !cleanUrl.startsWith("https://")) {
        return@AsyncFunction false
      }
      val ctx = appContext()
      val cleanName = fileName.trim().take(120)
      val targets = listOf(
        "com.dv.adm" to "com.dv.adm.AEditor",
        "com.dv.adm.pay" to "com.dv.adm.pay.AEditor",
      )
      for ((pkg, cls) in targets) {
        val intent = Intent(Intent.ACTION_VIEW).apply {
          setClassName(pkg, cls)
          data = Uri.parse(cleanUrl)
          putExtra(Intent.EXTRA_TEXT, cleanUrl)
          if (cleanName.isNotBlank()) {
            putExtra("com.android.extra.filename", cleanName)
          }
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        val launched = runCatching {
          ctx.startActivity(intent)
          true
        }.getOrDefault(false)
        if (launched) return@AsyncFunction true
      }
      false
    }

    AsyncFunction("openIn1dm") { url: String, fileName: String ->
      val cleanUrl = url.trim()
      if (!cleanUrl.startsWith("http://") && !cleanUrl.startsWith("https://")) {
        return@AsyncFunction false
      }
      val ctx = appContext()
      val cleanName = fileName.trim().take(120)
      val packages = listOf(
        "idm.internet.download.manager",
        "idm.internet.download.manager.plus",
        "idm.internet.download.manager.adm.lite",
      )
      for (pkg in packages) {
        val intent = Intent(Intent.ACTION_VIEW).apply {
          setPackage(pkg)
          data = Uri.parse(cleanUrl)
          if (cleanName.isNotBlank()) {
            putExtra("extra_filename", cleanName)
            putExtra("com.android.extra.filename", cleanName)
          }
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        val launched = runCatching {
          ctx.startActivity(intent)
          true
        }.getOrDefault(false)
        if (launched) return@AsyncFunction true
      }
      false
    }

    Function("getAppIntegritySync") {
      collectAppIntegrity()
    }

    AsyncFunction("getAppIntegrity") {
      collectAppIntegrity()
    }

    AsyncFunction("startHlsDownload") { appId: String, payloadJson: String ->
      val payload = JSONObject(payloadJson)
      val started = NovaHlsEngine.startOrEnqueue(
        appContext(),
        appId,
        payload.optString("title", "جاري التنزيل"),
        payload.optString("description", ""),
        payload.optString("destLocalPath", ""),
        payload.optString("quality", "auto"),
        payload.optJSONArray("candidates")?.toString() ?: "[]",
        payload.optString("vpsBaseUrl", "https://anime-nova.top"),
        payload.optJSONObject("vpsHeaders")?.toString() ?: "{}",
        payload.optJSONObject("metadata")?.toString() ?: "{}",
      )
      mapOf("started" to started)
    }

    AsyncFunction("pauseHlsDownload") { appId: String ->
      NovaHlsEngine.pause(appContext(), appId)
    }

    AsyncFunction("resumeHlsDownload") { appId: String ->
      NovaHlsEngine.resume(appContext(), appId)
    }

    AsyncFunction("cancelHlsDownload") { appId: String ->
      NovaHlsEngine.cancel(appContext(), appId, deleteFinal = true)
    }

    AsyncFunction("forgetHlsDownload") { appId: String ->
      NovaHlsEngine.forget(appContext(), appId)
    }

    AsyncFunction("listHlsDownloads") {
      NovaHlsEngine.list(appContext())
    }

    AsyncFunction("startMp4Download") { appId: String, payloadJson: String ->
      val payload = JSONObject(payloadJson)
      val started = NovaMp4Engine.startOrEnqueue(
        appContext(),
        appId,
        payload.optString("title", "جاري التنزيل"),
        payload.optString("description", ""),
        payload.optString("destLocalPath", ""),
        payload.optString("url", ""),
        payload.optJSONObject("headers")?.toString() ?: "{}",
        payload.optString("vpsBaseUrl", "https://anime-nova.top"),
        payload.optJSONObject("vpsHeaders")?.toString() ?: "{}",
        payload.optJSONObject("metadata")?.toString() ?: "{}",
      )
      mapOf("started" to started)
    }

    AsyncFunction("pauseMp4Download") { appId: String ->
      NovaMp4Engine.pause(appContext(), appId)
    }

    AsyncFunction("resumeMp4Download") { appId: String ->
      NovaMp4Engine.resume(appContext(), appId)
    }

    AsyncFunction("cancelMp4Download") { appId: String ->
      NovaMp4Engine.cancel(appContext(), appId, deleteFinal = true)
    }

    AsyncFunction("forgetMp4Download") { appId: String ->
      NovaMp4Engine.forget(appContext(), appId)
    }

    AsyncFunction("listMp4Downloads") {
      NovaMp4Engine.list(appContext())
    }

    AsyncFunction("isIgnoringBatteryOptimizations") {
      val ctx = appContext()
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) {
        true
      } else {
        val pm = ctx.getSystemService(Context.POWER_SERVICE) as? PowerManager
        pm?.isIgnoringBatteryOptimizations(ctx.packageName) ?: true
      }
    }

    AsyncFunction("exportMediaToGallery") {
      sourcePath: String, displayName: String, mimeType: String, albumName: String ->
      NovaMediaExporter.exportToGallery(appContext(), sourcePath, displayName, mimeType, albumName)
    }

    AsyncFunction("exportMediaToSafTree") {
      sourcePath: String, treeUri: String, displayName: String, mimeType: String ->
      NovaMediaExporter.exportToSafTree(appContext(), sourcePath, treeUri, displayName, mimeType)
    }

    AsyncFunction("requestIgnoreBatteryOptimizations") {
      val ctx = appContext()
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) {
        true
      } else {
        val pm = ctx.getSystemService(Context.POWER_SERVICE) as? PowerManager
        if (pm?.isIgnoringBatteryOptimizations(ctx.packageName) == true) {
          true
        } else {
          runCatching {
            val intent = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
              data = Uri.parse("package:" + ctx.packageName)
              addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            ctx.startActivity(intent)
            true
          }.getOrDefault(false)
        }
      }
    }
  }

  private fun collectAppIntegrity(): Map<String, Any> {
    val ctx = runCatching { appContext() }.getOrNull()
      ?: return mapOf(
        "packageName" to "",
        "certSha256" to "",
        "debuggable" to false,
        "hookDetected" to false,
      )
    val pkgName = runCatching { ctx.packageName }.getOrDefault("")
    val debuggable = runCatching {
      (ctx.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0
    }.getOrDefault(false)
    val certSha256 = readSigningCertSha256(ctx, pkgName)
    val hookDetected = detectTamperOrHookFrameworks()
    return mapOf(
      "packageName" to pkgName,
      "certSha256" to certSha256,
      "debuggable" to debuggable,
      "hookDetected" to hookDetected,
    )
  }

  @Suppress("DEPRECATION")
  private fun readSigningCertSha256(ctx: Context, pkgName: String): String {
    return runCatching {
      val pm = ctx.packageManager
      val sigBytes: ByteArray? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
        val info = pm.getPackageInfo(pkgName, PackageManager.GET_SIGNING_CERTIFICATES)
        val signingInfo = info.signingInfo
        val signers = if (signingInfo != null && signingInfo.hasMultipleSigners()) {
          signingInfo.apkContentsSigners
        } else {
          signingInfo?.signingCertificateHistory
        }
        signers?.firstOrNull()?.toByteArray()
      } else {
        val info = pm.getPackageInfo(pkgName, PackageManager.GET_SIGNATURES)
        info.signatures?.firstOrNull()?.toByteArray()
      }
      if (sigBytes == null || sigBytes.isEmpty()) return@runCatching ""
      val digest = MessageDigest.getInstance("SHA-256").digest(sigBytes)
      digest.joinToString("") { "%02x".format(it) }
    }.getOrDefault("")
  }

  private fun detectTamperOrHookFrameworks(): Boolean {
    val suspiciousClasses = listOf(
      "bin.mt.signature.KillerApplication",
      "bin.mt.apksignaturekillerplus.HookApplication",
      "cc.binmt.signature.PmsHookApplication",
      "np.manager.SignatureKiller",
      "de.robv.android.xposed.XposedBridge",
      "org.lsposed.lspd.core.Main",
    )
    for (cls in suspiciousClasses) {
      val found = runCatching { Class.forName(cls, false, javaClass.classLoader); true }.getOrDefault(false)
      if (found) return true
    }
    return false
  }

  private fun parseObject(raw: String): Map<String, String> {
    val result = linkedMapOf<String, String>()
    runCatching {
      val json = JSONObject(raw.ifBlank { "{}" })
      val keys = json.keys()
      while (keys.hasNext()) {
        val key = keys.next()
        val value = json.optString(key).trim()
        if (key.isNotBlank() && value.isNotBlank()) result[key] = value
      }
    }
    return result
  }

  private fun queryRecord(record: JSONObject, jobId: Long): Map<String, Any> {
    var status = "unknown"
    var statusCode = 0
    var bytesWritten = 0L
    var totalBytes = 0L
    var reasonCode = 0
    var reasonMessage = ""

    val cursor: Cursor? = runCatching {
      manager().query(DownloadManager.Query().setFilterById(jobId))
    }.getOrNull()

    cursor.use { rows ->
      if (rows != null && rows.moveToFirst()) {
        statusCode = rows.getInt(rows.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS))
        status = when (statusCode) {
          DownloadManager.STATUS_PENDING -> "pending"
          DownloadManager.STATUS_RUNNING -> "running"
          DownloadManager.STATUS_PAUSED -> "paused"
          DownloadManager.STATUS_SUCCESSFUL -> "successful"
          DownloadManager.STATUS_FAILED -> "failed"
          else -> "unknown"
        }
        bytesWritten = rows.getLong(
          rows.getColumnIndexOrThrow(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR),
        )
        totalBytes = rows.getLong(
          rows.getColumnIndexOrThrow(DownloadManager.COLUMN_TOTAL_SIZE_BYTES),
        )
        val reasonIndex = rows.getColumnIndex(DownloadManager.COLUMN_REASON)
        if (reasonIndex >= 0 && !rows.isNull(reasonIndex)) {
          reasonCode = rows.getInt(reasonIndex)
          reasonMessage = downloadReasonMessage(statusCode, reasonCode)
        }
      }
    }

    return mapOf(
      "appId" to record.optString("appId"),
      "jobId" to jobId,
      "status" to status,
      "bytesWritten" to bytesWritten,
      "totalBytes" to totalBytes,
      "localPath" to record.optString("localPath"),
      "metadataJson" to record.optString("metadataJson", "{}"),
      "reasonCode" to reasonCode,
      "reasonMessage" to reasonMessage,
    )
  }

  private fun downloadReasonMessage(statusCode: Int, reasonCode: Int): String {
    if (statusCode == DownloadManager.STATUS_FAILED) {
      return when (reasonCode) {
        DownloadManager.ERROR_INSUFFICIENT_SPACE ->
          "مساحة التخزين غير كافية"
        DownloadManager.ERROR_FILE_ERROR ->
          "تعذر إنشاء ملف التنزيل أو الكتابة إليه"
        DownloadManager.ERROR_UNHANDLED_HTTP_CODE ->
          "الخادم أعاد استجابة HTTP غير مدعومة"
        DownloadManager.ERROR_HTTP_DATA_ERROR ->
          "انقطع نقل البيانات أو وصلت بيانات غير صالحة"
        DownloadManager.ERROR_TOO_MANY_REDIRECTS ->
          "عدد إعادة التوجيهات من الخادم كبير جداً"
        DownloadManager.ERROR_DEVICE_NOT_FOUND ->
          "مجلد التنزيل غير متاح على الجهاز"
        DownloadManager.ERROR_CANNOT_RESUME ->
          "تعذر استئناف التنزيل"
        DownloadManager.ERROR_FILE_ALREADY_EXISTS ->
          "ملف التنزيل موجود مسبقاً"
        DownloadManager.ERROR_UNKNOWN ->
          "فشل غير معروف من Android DownloadManager"
        else ->
          "فشل التنزيل من Android (رمز $reasonCode)"
      }
    }
    if (statusCode == DownloadManager.STATUS_PAUSED) {
      return when (reasonCode) {
        DownloadManager.PAUSED_WAITING_TO_RETRY -> "ينتظر إعادة المحاولة"
        DownloadManager.PAUSED_WAITING_FOR_NETWORK -> "ينتظر اتصال الشبكة"
        DownloadManager.PAUSED_QUEUED_FOR_WIFI -> "ينتظر شبكة Wi‑Fi"
        DownloadManager.PAUSED_UNKNOWN -> "متوقف مؤقتاً بسبب النظام"
        else -> "متوقف مؤقتاً (رمز $reasonCode)"
      }
    }
    return ""
  }

  private fun removeStoredJob(appId: String, cancel: Boolean): Boolean {
    val key = preferenceKey(appId)
    val raw = prefs().getString(key, null) ?: return false
    val jobId = runCatching { JSONObject(raw).optLong("jobId", -1L) }.getOrDefault(-1L)
    if (cancel && jobId > 0) runCatching { manager().remove(jobId) }
    prefs().edit().remove(key).apply()
    return true
  }
}