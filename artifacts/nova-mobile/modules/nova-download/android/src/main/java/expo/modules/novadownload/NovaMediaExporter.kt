package expo.modules.novadownload

import android.content.ContentValues
import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import androidx.documentfile.provider.DocumentFile
import java.io.File
import java.io.FileInputStream
import java.io.IOException
import java.io.OutputStream

/**
 * Streaming export of a completed download out of app-private storage.
 *
 * Why this exists (verified against expo-media-library@17.0.6 and
 * expo-file-system@18.0.12 native code):
 * - createAssetAsync copies with a single FileChannel.transferTo(0, size),
 *   which commonly fails around 2 GiB, and always lands in DCIM root.
 * - Album placement there is legacy public-directory File code that scoped
 *   storage rejects on Android 11+, so "Nova Anime album" never happened.
 * - SAF export through writeAsStringAsync loads the whole file as one
 *   base64 string and truncates on every write, capping it at ~64 MiB.
 *
 * Here the copy is a bounded-buffer stream, so size is limited only by
 * free space. Gallery exports go to Movies/Nova Anime via MediaStore
 * RELATIVE_PATH (a real album, no read permission needed to insert on
 * Android 10+). SAF exports create the document inside the user-picked
 * tree and stream into it, which also works below Android 10 where this
 * APK holds no storage write permission.
 *
 * Every failure carries a stable stage token (saf_create_failed,
 * mediastore_insert_failed, ...) plus the cause class, so JS logging can
 * name the exact stage instead of swallowing it as "unknown" — which is
 * what happened on a real Android 14 .ts save on 2026-12-16.
 */
object NovaMediaExporter {
  private const val BUFFER_BYTES = 256 * 1024

  private fun stageError(token: String, cause: Throwable): IOException =
    IOException("$token:${cause.javaClass.simpleName}", cause)

  private fun streamCopy(source: File, out: OutputStream): Long {
    var total = 0L
    FileInputStream(source).use { input ->
      val buffer = ByteArray(BUFFER_BYTES)
      while (true) {
        val read = input.read(buffer)
        if (read < 0) break
        if (read > 0) {
          out.write(buffer, 0, read)
          total += read
        }
      }
      out.flush()
    }
    return total
  }

  private fun requireSource(sourcePath: String): File {
    // JS hands over a file:// URI whose Arabic/space segments may be
    // percent-encoded; Uri.path decodes them back to a real fs path.
    val clean = if (sourcePath.startsWith("file://")) {
      Uri.parse(sourcePath).path ?: sourcePath.removePrefix("file://")
    } else {
      sourcePath
    }
    val file = File(clean)
    if (!file.isFile || file.length() <= 0L) {
      throw IOException("source_missing")
    }
    return file
  }

  private fun queryDisplayName(context: Context, uri: Uri): String? =
    runCatching {
      context.contentResolver.query(
        uri, arrayOf(MediaStore.MediaColumns.DISPLAY_NAME), null, null, null,
      )?.use { cursor ->
        if (cursor.moveToFirst()) cursor.getString(0) else null
      }
    }.getOrNull()

  /** Returns mapOf(uri, bytesWritten, displayName). Android 10+ only. */
  fun exportToGallery(
    context: Context,
    sourcePath: String,
    displayName: String,
    mimeType: String,
    albumName: String,
  ): Map<String, Any> {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
      throw IOException("gallery_export_needs_android10")
    }
    val source = requireSource(sourcePath)
    val resolver = context.contentResolver
    val collection = MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
    val values = ContentValues().apply {
      put(MediaStore.MediaColumns.DISPLAY_NAME, displayName)
      put(MediaStore.MediaColumns.MIME_TYPE, mimeType)
      put(
        MediaStore.MediaColumns.RELATIVE_PATH,
        Environment.DIRECTORY_MOVIES + "/" + albumName,
      )
      put(MediaStore.MediaColumns.IS_PENDING, 1)
    }
    val uri = try {
      resolver.insert(collection, values)
    } catch (e: Exception) {
      throw stageError("mediastore_insert_failed", e)
    } ?: throw IOException("mediastore_insert_failed")
    try {
      val out = try {
        resolver.openOutputStream(uri, "wt")
      } catch (e: Exception) {
        throw stageError("mediastore_open_failed", e)
      } ?: throw IOException("mediastore_open_failed")
      val written = try {
        out.use { streamCopy(source, it) }
      } catch (e: IOException) {
        if (e.message == "source_missing") throw e
        throw stageError("mediastore_copy_failed", e)
      }
      if (written != source.length()) {
        throw IOException("copy_incomplete")
      }
      val done = ContentValues().apply {
        put(MediaStore.MediaColumns.IS_PENDING, 0)
      }
      resolver.update(uri, done, null, null)
      return mapOf(
        "uri" to uri.toString(),
        "bytesWritten" to written.toDouble(),
        "displayName" to (queryDisplayName(context, uri) ?: displayName),
      )
    } catch (e: Exception) {
      runCatching { resolver.delete(uri, null, null) }
      throw e
    }
  }

  /** treeUri is the SAF directory URI from the system picker. */
  fun exportToSafTree(
    context: Context,
    sourcePath: String,
    treeUriString: String,
    displayName: String,
    mimeType: String,
  ): Map<String, Any> {
    val source = requireSource(sourcePath)
    val resolver = context.contentResolver
    val tree = DocumentFile.fromTreeUri(context, Uri.parse(treeUriString))
      ?: throw IOException("saf_create_failed:NoTree")
    // Some providers reject a display name that already carries an
    // extension for the given MIME type; retry once with the bare name
    // and let the provider append the extension itself.
    val bareName = displayName.substringBeforeLast('.', displayName)
    var created: DocumentFile? = null
    var lastCreateError: Exception? = null
    for (candidate in listOf(displayName, bareName).distinct()) {
      try {
        created = tree.createFile(mimeType, candidate)
        if (created != null) break
      } catch (e: Exception) {
        lastCreateError = e
      }
    }
    val doc = created ?: throw (
      lastCreateError?.let { stageError("saf_create_failed", it) }
        ?: IOException("saf_create_failed")
      )
    try {
      val out = try {
        resolver.openOutputStream(doc.uri, "wt")
      } catch (e: Exception) {
        throw stageError("saf_open_failed", e)
      } ?: throw IOException("saf_open_failed")
      val written = try {
        out.use { streamCopy(source, it) }
      } catch (e: IOException) {
        if (e.message == "source_missing") throw e
        throw stageError("saf_copy_failed", e)
      }
      if (written != source.length()) {
        throw IOException("copy_incomplete")
      }
      return mapOf(
        "uri" to doc.uri.toString(),
        "bytesWritten" to written.toDouble(),
        "displayName" to (doc.name ?: displayName),
      )
    } catch (e: Exception) {
      runCatching { doc.delete() }
      throw e
    }
  }
}
