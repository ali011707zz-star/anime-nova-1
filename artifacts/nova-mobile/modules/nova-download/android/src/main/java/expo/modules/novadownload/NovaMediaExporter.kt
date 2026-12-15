package expo.modules.novadownload

import android.content.ContentValues
import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.DocumentsContract
import android.provider.MediaStore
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
 * tree and stream into it, which also works on Android <= 12 where this
 * APK holds no storage write permission.
 */
object NovaMediaExporter {
  private const val BUFFER_BYTES = 256 * 1024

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
    val clean = sourcePath.removePrefix("file://")
    val file = File(clean)
    if (!file.isFile || file.length() <= 0L) {
      throw IOException("source_missing")
    }
    return file
  }

  /** Returns mapOf(uri, bytesWritten). Android 10+ only. */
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
    val uri = resolver.insert(collection, values)
      ?: throw IOException("mediastore_insert_failed")
    try {
      val written = resolver.openOutputStream(uri)?.use { out ->
        streamCopy(source, out)
      } ?: throw IOException("mediastore_open_failed")
      if (written != source.length()) {
        throw IOException("copy_incomplete")
      }
      val done = ContentValues().apply {
        put(MediaStore.MediaColumns.IS_PENDING, 0)
      }
      resolver.update(uri, done, null, null)
      return mapOf("uri" to uri.toString(), "bytesWritten" to written.toDouble())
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
    val treeUri = Uri.parse(treeUriString)
    val parentDocumentId = DocumentsContract.getTreeDocumentId(treeUri)
    val parentUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, parentDocumentId)
    val docUri = DocumentsContract.createDocument(resolver, parentUri, mimeType, displayName)
      ?: throw IOException("saf_create_failed")
    try {
      val written = resolver.openOutputStream(docUri)?.use { out ->
        streamCopy(source, out)
      } ?: throw IOException("saf_open_failed")
      if (written != source.length()) {
        throw IOException("copy_incomplete")
      }
      return mapOf("uri" to docUri.toString(), "bytesWritten" to written.toDouble())
    } catch (e: Exception) {
      runCatching { DocumentsContract.deleteDocument(resolver, docUri) }
      throw e
    }
  }
}
