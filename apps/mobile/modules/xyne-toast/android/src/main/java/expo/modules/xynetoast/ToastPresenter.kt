package expo.modules.xynetoast

import android.animation.ValueAnimator
import android.app.Activity
import android.provider.Settings
import android.util.Log
import android.view.View
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import java.lang.ref.WeakReference

/**
 * Shows, updates and removes toasts, one visible at a time.
 *
 * A new toast replaces the one on screen: the old slides away while the new
 * one rises, both at once. A toast shown again under the same id while it is
 * still up is updated in place instead.
 */
class ToastPresenter : ToastControllerDelegate {
  /** `(id, type, extra)` for every event, sent on to JavaScript. */
  var emit: ((String, String, Map<String, Any?>) -> Unit)? = null

  private val toasts = mutableListOf<ToastController>()
  private var activityRef: WeakReference<Activity>? = null
  private var insetTopDp = 0f
  private var insetBottomDp = 0f

  /** System bars and keyboard of the activity's window, in px. */
  private var barTop = 0
  private var barBottom = 0
  private var keyboard = 0
  private var watchedDecor: WeakReference<View>? = null

  private fun reduceMotion(activity: Activity): Boolean =
    !ValueAnimator.areAnimatorsEnabled() ||
      Settings.Global.getFloat(activity.contentResolver, Settings.Global.TRANSITION_ANIMATION_SCALE, 1f) == 0f

  // MARK: API

  fun show(activity: Activity, config: ToastConfig) {
    toasts.firstOrNull { it.id == config.id && !it.isExiting }?.let {
      it.update(config)
      return
    }

    // A toast belongs to the activity it was shown over; one left on another is removed.
    if (activityRef?.get() !== activity) {
      toasts.toList().forEach { it.tearDown() }
      activityRef = WeakReference(activity)
    }
    if (activity.isFinishing || activity.window.decorView.windowToken == null) {
      reportFailed(config.id)
      return
    }
    watchInsets(activity)

    val motion = reduceMotion(activity)
    toasts.filter { !it.isExiting }.forEach { it.exit(ToastDismissReason.REPLACED, true, motion) }
    toasts.filter { it.id == config.id }.forEach { it.isSilenced = true }

    val toast = ToastController(activity, config, this)
    toasts.add(toast)
    runCatching { toast.enter(motion) }.onFailure {
      // Usually the activity's window went away between the check and the add.
      Log.w("XyneToast", "Could not show toast \"${config.id}\"", it)
      toasts.remove(toast)
      reportFailed(config.id)
    }
  }

  /**
   * Tells JS a toast it asked for never showed, so it can let go of it: no
   * other event will ever come for that id.
   */
  fun reportFailed(id: String) {
    emit?.invoke(id, "dismiss", mapOf("reason" to ToastDismissReason.FAILED.value))
  }

  fun update(config: ToastConfig) {
    toasts.firstOrNull { it.id == config.id && !it.isExiting }?.update(config)
  }

  fun hide(id: String) {
    val activity = activityRef?.get() ?: return
    toasts.filter { it.id == id }.forEach { it.exit(ToastDismissReason.PROGRAMMATIC, true, reduceMotion(activity)) }
  }

  fun hideAll() {
    val activity = activityRef?.get() ?: return
    toasts.toList().forEach { it.exit(ToastDismissReason.PROGRAMMATIC, true, reduceMotion(activity)) }
  }

  fun setInsets(top: Float, bottom: Float) {
    if (top == insetTopDp && bottom == insetBottomDp) return
    insetTopDp = top
    insetBottomDp = bottom
    toasts.forEach { it.updateEdge(true) }
  }

  /** The activity is going away: its windows go with it, at once. */
  fun activityDestroyed() {
    toasts.toList().forEach { it.tearDown() }
    activityRef = null
  }

  // MARK: Insets

  /**
   * Follows the activity's system bars and keyboard. Read without consuming,
   * so the app's own inset handling sees them as before.
   */
  private fun watchInsets(activity: Activity) {
    val decor = activity.window.decorView
    if (watchedDecor?.get() === decor) return
    watchedDecor = WeakReference(decor)

    ViewCompat.getRootWindowInsets(decor)?.let { read(it) }
    // Every inset change — bars, cutout, keyboard — ends in a layout pass,
    // including a keyboard under adjustNothing that leaves the decor's size alone.
    decor.viewTreeObserver.addOnGlobalLayoutListener {
      ViewCompat.getRootWindowInsets(decor)?.let { insets ->
        if (read(insets)) toasts.forEach { it.updateEdge(true) }
      }
    }
  }

  /** Takes the insets in; whether anything changed. */
  private fun read(insets: WindowInsetsCompat): Boolean {
    val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
    val ime = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
    val changed = bars.top != barTop || bars.bottom != barBottom || ime != keyboard
    barTop = bars.top
    barBottom = bars.bottom
    keyboard = ime
    return changed
  }

  // MARK: ToastControllerDelegate

  override fun edgeOffset(config: ToastConfig): Int {
    val density = activityRef?.get()?.resources?.displayMetrics?.density ?: 1f
    return when (config.position) {
      ToastConfig.Position.BOTTOM -> {
        val resting = barBottom + ((config.offset ?: insetBottomDp) * density).toInt()
        if (config.avoidKeyboard) maxOf(resting, keyboard) else resting
      }
      ToastConfig.Position.TOP -> barTop + ((config.offset ?: insetTopDp) * density).toInt()
    }
  }

  override fun emit(toast: ToastController, type: String, extra: Map<String, Any?>) {
    if (toast.isSilenced) return
    emit?.invoke(toast.id, type, extra)
  }

  override fun requestDismiss(toast: ToastController, reason: ToastDismissReason) {
    val activity = activityRef?.get()
    // A swipe has already carried the card off-screen; it only needs removing.
    toast.exit(reason, reason != ToastDismissReason.SWIPE, activity?.let { reduceMotion(it) } ?: true)
  }

  override fun didFinish(toast: ToastController) {
    toasts.remove(toast)
  }
}
