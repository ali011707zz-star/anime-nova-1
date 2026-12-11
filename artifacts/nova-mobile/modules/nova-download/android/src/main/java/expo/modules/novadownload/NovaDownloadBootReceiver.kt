package expo.modules.novadownload

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/**
 * Resumes unfinished native downloads after device reboot or app update,
 * without waiting for the user to open the app. Paused/failed/successful
 * jobs are left untouched; partial segments/chunks are always kept.
 */
class NovaDownloadBootReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent?) {
    val action = intent?.action ?: return
    if (action != Intent.ACTION_BOOT_COMPLETED &&
      action != Intent.ACTION_MY_PACKAGE_REPLACED
    ) return
    val appCtx = context.applicationContext
    runCatching { NovaHlsEngine.resumePending(appCtx) }
    runCatching { NovaMp4Engine.resumePending(appCtx) }
    runCatching { NovaHlsForegroundService.ensureRunning(appCtx) }
  }
}
