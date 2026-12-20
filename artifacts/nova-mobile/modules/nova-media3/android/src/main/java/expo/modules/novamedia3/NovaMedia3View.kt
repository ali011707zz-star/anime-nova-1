package expo.modules.novamedia3

import android.app.PictureInPictureParams
import android.content.Context
import android.graphics.Color
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Rational
import android.view.LayoutInflater
import android.view.TextureView
import android.view.ViewGroup
import androidx.media3.common.C
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.AspectRatioFrameLayout
import androidx.media3.ui.PlayerView
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView

@UnstableApi
class NovaMedia3View(
  context: Context,
  appContext: AppContext
) : ExpoView(context, appContext) {
  private val mainHandler = Handler(Looper.getMainLooper())
  /*
   * PlayerView defaults to SurfaceView. SurfaceView is a separate window
   * surface, not a normal child of the React Native hierarchy. After the
   * phone rotates into the TV landscape layout, some TV GPUs can retain the
   * old surface crop and composite a differently coloured rectangle over one
   * side of the video. The TV player is always rendered below React Native
   * controls, so keep it as a TextureView in the same clipped hierarchy.
   */
  private var surfaceType = "textureView"
  private var playerView = inflatePlayerView()
  private var exoPlayer: ExoPlayer? = null
  private var currentUrl: String? = null
  private var headersJson = "{}"
  private var initialPositionSeconds = 0.0
  private var pendingSeekSeconds: Double? = null
  private var lastCommandSequence = 0L
  private var attached = false
  private var shouldAutoPlay = true
  private var playerGeneration = 0L
  private var surfaceResetPending = false
  private var surfacePrimed = false
  private var lastMeasuredWidth = 0
  private var lastMeasuredHeight = 0
  /*
   * Expo can deliver sourceUrl and sourceHeaders as two prop updates during
   * one React render. Rebuilding ExoPlayer synchronously in both setters
   * creates a short-lived player with stale headers and can race a second
   * release/prepare on Android. Coalesce the pair into one main-thread turn.
   */
  private val prepareRunnable = Runnable {
    if (attached) prepareCurrentSource()
  }

  private val onPlaybackState by EventDispatcher()
  private val onProgress by EventDispatcher()
  private val onPlayerError by EventDispatcher()

  private val progressRunnable = object : Runnable {
    override fun run() {
      if (!attached) return
      try {
        exoPlayer?.let { emitProgress(it) }
      } catch (_: Throwable) {
        // A dropped event must never kill the progress chain: without it
        // the JS bar/subtitles freeze while playback keeps advancing.
      } finally {
        if (attached) mainHandler.postDelayed(this, 500L)
      }
    }
  }

  private fun startProgressUpdates() {
    if (!attached) return
    mainHandler.removeCallbacks(progressRunnable)
    mainHandler.post(progressRunnable)
  }

  init {
    setBackgroundColor(Color.BLACK)
    configurePlayerView(playerView)
    addView(playerView)
    /*
     * Do not let a video child escape the measured TV viewport. This was
     * previously false to accommodate animated controls, but controls are
     * React Native siblings, not children of this native view.
     */
    clipChildren = true
    clipToPadding = true
  }

  override fun onSizeChanged(width: Int, height: Int, oldWidth: Int, oldHeight: Int) {
    super.onSizeChanged(width, height, oldWidth, oldHeight)
    val changed = width > 0 && height > 0 &&
      (width != lastMeasuredWidth || height != lastMeasuredHeight)
    val wasAlreadyMeasured = lastMeasuredWidth > 0 && lastMeasuredHeight > 0
    lastMeasuredWidth = width
    lastMeasuredHeight = height
    if (changed && wasAlreadyMeasured && (width != oldWidth || height != oldHeight)) {
      /*
       * requestLayout()/invalidate() alone does not recreate a SurfaceTexture.
       * On some Android TV GPU drivers the old texture transform survives the
       * landscape relayout and is composited over one side of the new frame.
       * Recreate the TextureView after the parent has settled, while keeping the
       * same ExoPlayer instance and playback position.
       */
      scheduleSurfaceReset()
    }
    if (!surfacePrimed && width > 0 && height > 0 && attached && exoPlayer != null) {
      /*
       * The first real TV layout can happen after the player is attached.
       * Normalize that first SurfaceTexture as well; otherwise the first
       * decoded frame can inherit a pre-layout crop from the view hierarchy.
       */
      scheduleSurfaceReset()
    }
  }

  private fun inflatePlayerView(): PlayerView =
    LayoutInflater.from(context).inflate(
      if (surfaceType == "surfaceView") R.layout.nova_media3_player_surface_view
      else R.layout.nova_media3_player_view,
      this, false
    ) as PlayerView

  /**
   * Switch the video surface in place, keeping the same ExoPlayer,
   * position and buffering. "surfaceView" is for Pad 6 / Note 10 class
   * devices whose TextureView stays black; everything else keeps the
   * default TextureView. The React Native controls above are untouched,
   * so the player design/buttons/features are identical either way.
   */
  fun setSurfaceType(value: String?) {
    val next = if (value == "surfaceView") "surfaceView" else "textureView"
    if (next == surfaceType) return
    surfaceType = next
    if (!attached) {
      // Not on screen yet: swap the (playerless) view so first attach
      // already uses the requested surface.
      val oldView = playerView
      removeView(oldView)
      val replacement = inflatePlayerView()
      configurePlayerView(replacement)
      playerView = replacement
      addView(replacement, 0)
      return
    }
    resetVideoSurface()
  }

  private fun configurePlayerView(view: PlayerView) {
    view.layoutParams = LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT,
      ViewGroup.LayoutParams.MATCH_PARENT
    )
    view.useController = false
    view.setShowBuffering(PlayerView.SHOW_BUFFERING_NEVER)
    /*
     * Never leave the previous decoded frame visible while a new surface or
     * source is being attached. On affected TV GPUs that stale buffer can
     * remain composited over only one half of the view.
     */
    view.setKeepContentOnPlayerReset(false)
    view.setShutterBackgroundColor(Color.BLACK)
    view.resizeMode = AspectRatioFrameLayout.RESIZE_MODE_FIT
    /*
     * A transparent TextureView lets the window compositor blend stale
     * content below the video. The video surface is always opaque and its
     * parent already supplies the black shutter background.
     */
    (view.videoSurfaceView as? TextureView)?.apply {
      setOpaque(true)
      alpha = 1f
    }
  }

  private fun scheduleSurfaceReset() {
    if (surfaceType == "surfaceView") return
    if (surfaceResetPending || !attached || exoPlayer == null) return
    surfacePrimed = true
    surfaceResetPending = true
    mainHandler.post {
      surfaceResetPending = false
      if (!attached || exoPlayer == null || width <= 0 || height <= 0) return@post
      resetVideoSurface()
    }
  }

  private fun resetVideoSurface() {
    val player = exoPlayer ?: return
    val oldView = playerView
    /*
     * Detach first so the old SurfaceTexture is released instead of remaining
     * as a second compositor layer. The player itself stays alive, so HLS
     * buffering and the current position are preserved.
     */
    oldView.player = null
    removeView(oldView)

    val replacement = inflatePlayerView()
    configurePlayerView(replacement)
    playerView = replacement
    addView(replacement, 0)
    replacement.player = player
    player.videoScalingMode = C.VIDEO_SCALING_MODE_SCALE_TO_FIT
    replacement.requestLayout()
    replacement.invalidate()
  }

  fun setSourceUrl(value: String?) {
    val next = value?.trim().takeUnless { it.isNullOrEmpty() }
    if (next == currentUrl) return
    currentUrl = next
    pendingSeekSeconds = null
    schedulePrepare()
  }

  fun setSourceHeaders(value: String?) {
    val next = value?.takeUnless { it.isBlank() } ?: "{}"
    if (next == headersJson) return
    headersJson = next
    schedulePrepare()
  }

  fun setInitialPosition(value: Double) {
    if (value.isFinite() && value >= 0) initialPositionSeconds = value
  }

  fun setContentFit(value: String?) {
    playerView.resizeMode = when (value?.lowercase()) {
      "cover" -> AspectRatioFrameLayout.RESIZE_MODE_ZOOM
      "fill" -> AspectRatioFrameLayout.RESIZE_MODE_FILL
      else -> AspectRatioFrameLayout.RESIZE_MODE_FIT
    }
  }

  fun applyCommand(raw: String?) {
    if (raw.isNullOrBlank()) return
    val parts = raw.split(':', limit = 3)
    if (parts.size < 2) return
    val sequence = parts[0].toLongOrNull() ?: return
    if (sequence <= lastCommandSequence) return
    lastCommandSequence = sequence
    when (parts[1]) {
      "play" -> {
        shouldAutoPlay = true
        exoPlayer?.play()
        startProgressUpdates()
      }
      "pause" -> {
        shouldAutoPlay = false
        exoPlayer?.pause()
      }
      "seek" -> parts.getOrNull(2)?.toDoubleOrNull()?.let { target ->
        // Never lose a seek that arrives before the player is ready
        // (source switch / surface remount): apply it on STATE_READY.
        pendingSeekSeconds = target
        exoPlayer?.let { player ->
          player.seekTo((target * 1000).toLong())
          emitProgress(player)
        }
        startProgressUpdates()
      }
      "speed" -> parts.getOrNull(2)?.toFloatOrNull()?.takeIf { it > 0f }?.let {
        exoPlayer?.setPlaybackSpeed(it)
      }
      "volume" -> parts.getOrNull(2)?.toFloatOrNull()?.coerceIn(0f, 1f)?.let {
        exoPlayer?.volume = it
      }
      "pip" -> enterPictureInPicture()
    }
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    attached = true
    schedulePrepare()
    startProgressUpdates()
  }

  override fun onDetachedFromWindow() {
    attached = false
    surfaceResetPending = false
    surfacePrimed = false
    mainHandler.removeCallbacks(prepareRunnable)
    mainHandler.removeCallbacks(progressRunnable)
    pendingSeekSeconds = null
    releasePlayer()
    super.onDetachedFromWindow()
  }

  private fun schedulePrepare() {
    if (!attached) return
    mainHandler.removeCallbacks(prepareRunnable)
    mainHandler.post(prepareRunnable)
  }

  private fun prepareCurrentSource() {
    val url = currentUrl ?: run {
      releasePlayer()
      emitState("idle", false)
      return
    }

    releasePlayer()
    /*
     * The default Media3 load control is tuned for short, reliable streams.
     * Our sources can take several seconds to deliver a segment, especially
     * when the CDN is reached through a redirect/proxy. Keep a real safety
     * buffer instead of starting playback again after roughly one segment.
     */
    val loadControl = DefaultLoadControl.Builder()
      .setBufferDurationsMs(
        15_000, // minBufferMs
        60_000, // maxBufferMs
        2_500,  // bufferForPlaybackMs
        5_000,  // bufferForPlaybackAfterRebufferMs
      )
      .setBackBuffer(15_000, false)
      .build()
    /*
     * Use Media3 directly for TV instead of expo-video's renderer wrapper.
     * Decoder fallback lets Media3 retry with a compatible codec when the
     * hardware decoder reports a bad surface/color configuration.
     */
    val renderersFactory = DefaultRenderersFactory(context)
      .setEnableDecoderFallback(true)
    val player = ExoPlayer.Builder(context, renderersFactory)
      .setLoadControl(loadControl)
      .build()
    exoPlayer = player
    val generation = playerGeneration
    playerView.player = player
    player.videoScalingMode = C.VIDEO_SCALING_MODE_SCALE_TO_FIT
    if (!surfacePrimed && width > 0 && height > 0) {
      scheduleSurfaceReset()
    }
    player.addListener(object : Player.Listener {
      override fun onPlaybackStateChanged(state: Int) {
        if (exoPlayer !== player || generation != playerGeneration) return
        when (state) {
          Player.STATE_BUFFERING -> emitState("loading", player.isPlaying)
          Player.STATE_READY -> {
            val pendingSeek = pendingSeekSeconds
            if (pendingSeek != null) {
              pendingSeekSeconds = null
              initialPositionSeconds = 0.0
              player.seekTo((pendingSeek * 1000).toLong())
            } else if (initialPositionSeconds > 0) {
              player.seekTo((initialPositionSeconds * 1000).toLong())
              initialPositionSeconds = 0.0
            }
            if (shouldAutoPlay) player.play()
            emitState("readyToPlay", player.isPlaying)
          }
          Player.STATE_ENDED -> emitState("ended", false)
          Player.STATE_IDLE -> emitState("idle", false)
        }
      }

      override fun onPositionDiscontinuity(
        oldPosition: Player.PositionInfo,
        newPosition: Player.PositionInfo,
        reason: Int
      ) {
        if (exoPlayer !== player || generation != playerGeneration) return
        // Confirm seeks/discontinuities immediately instead of waiting
        // for the next 500ms progress tick.
        emitProgress(player)
      }

      override fun onIsPlayingChanged(isPlaying: Boolean) {
        if (exoPlayer !== player || generation != playerGeneration) return
        emitState(if (player.playbackState == Player.STATE_BUFFERING) "loading" else "readyToPlay", isPlaying)
      }

      override fun onPlayerError(error: PlaybackException) {
        if (exoPlayer !== player || generation != playerGeneration) return
        emitError(error, player)
      }
    })

    try {
      player.setMediaSource(NovaMediaSourceFactory.buildMediaSource(context, url, headersJson))
      player.prepare()
      startProgressUpdates()
    } catch (error: Throwable) {
      emitError(error)
    }
  }

  private fun emitState(state: String, isPlaying: Boolean) {
    val player = exoPlayer
    onPlaybackState(
      mapOf(
        "state" to state,
        "isPlaying" to isPlaying,
        "currentTime" to positionSeconds(player),
        "duration" to durationSeconds(player),
        "bufferedPosition" to bufferedSeconds(player)
      )
    )
  }

  private fun emitProgress(player: ExoPlayer) {
    onProgress(
      mapOf(
        "state" to if (player.playbackState == Player.STATE_BUFFERING) "loading" else "readyToPlay",
        "isPlaying" to player.isPlaying,
        "currentTime" to positionSeconds(player),
        "duration" to durationSeconds(player),
        "bufferedPosition" to bufferedSeconds(player)
      )
    )
  }

  private fun emitError(error: Throwable, player: ExoPlayer? = exoPlayer) {
    onPlayerError(
      mapOf(
        "state" to "error",
        "message" to (error.message ?: error.javaClass.simpleName),
        "isPlaying" to false,
        "currentTime" to positionSeconds(player),
        "duration" to durationSeconds(player),
        "bufferedPosition" to bufferedSeconds(player)
      )
    )
  }

  /**
   * Content-timeline position, not period-relative currentPosition: on
   * multi-period/discontinuity HLS the period position can sit still while
   * playback advances, freezing the bar and subtitles.
   */
  private fun positionSeconds(player: ExoPlayer?): Double {
    if (player == null) return 0.0
    val content = player.contentPosition
    val current = player.currentPosition
    val chosen = when {
      content != C.TIME_UNSET && content >= 0 -> content
      current >= 0 -> current
      else -> 0L
    }
    return chosen.coerceAtLeast(0L) / 1000.0
  }

  private fun bufferedSeconds(player: ExoPlayer?): Double {
    if (player == null) return 0.0
    val buffered = player.bufferedPosition
    return if (buffered == C.TIME_UNSET || buffered < 0) positionSeconds(player)
    else maxOf(buffered.coerceAtLeast(0L) / 1000.0, positionSeconds(player))
  }

  private fun durationSeconds(player: ExoPlayer?): Double {
    val content = player?.contentDuration ?: C.TIME_UNSET
    val duration = if (content != C.TIME_UNSET && content >= 0) content
      else player?.duration ?: C.TIME_UNSET
    return if (duration == C.TIME_UNSET || duration < 0) 0.0 else duration / 1000.0
  }

  private fun releasePlayer() {
    playerGeneration += 1
    playerView.player = null
    exoPlayer?.release()
    exoPlayer = null
  }

  private fun enterPictureInPicture() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val activity = appContext.currentActivity ?: return
    if (activity.isFinishing || activity.isDestroyed) return
    val params = PictureInPictureParams.Builder()
      .setAspectRatio(Rational(16, 9))
      .build()
    activity.enterPictureInPictureMode(params)
  }
}