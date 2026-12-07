package expo.modules.xynetoast

import android.annotation.SuppressLint
import android.app.Activity
import android.graphics.PixelFormat
import android.graphics.Rect
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.GestureDetector
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.WindowManager
import android.view.inspector.WindowInspector
import android.widget.FrameLayout
import kotlin.math.abs
import kotlin.math.hypot
import kotlin.math.min
import kotlin.math.sign

enum class ToastDismissReason(val value: String) {
  TIMEOUT("timeout"),
  SWIPE("swipe"),
  ACTION("action"),
  CLOSE("close"),
  PRESS("press"),
  PROGRAMMATIC("programmatic"),
  REPLACED("replaced"),
  /** It could not be shown: no screen to show it over, or its window would not open. */
  FAILED("failed"),
}

interface ToastControllerDelegate {
  /** Distance of the edge line from the screen edge, in px. */
  fun edgeOffset(config: ToastConfig): Int
  fun emit(toast: ToastController, type: String, extra: Map<String, Any?> = emptyMap())
  fun requestDismiss(toast: ToastController, reason: ToastDismissReason)
  fun didFinish(toast: ToastController)
}

/**
 * One toast, from arrival to removal, in a window of its own.
 *
 * The window is as wide as the screen and as tall as the card plus its insets,
 * and sits on the edge line — the bottom inset, or the keyboard. Its bounds
 * clip, so the card rises out of that line rather than sliding over whatever
 * is below it. A window rather than a view in the activity: added when shown,
 * it is above any dialog already open, as a sheet is.
 *
 * The card carries all of its motion itself: `translationY` for the enter and
 * exit, `translationX` for the swipe, and its scale for the press.
 *
 * Only the card takes touches. The window is wider and taller than it, and
 * another window never sees a touch that lands in this one, so a touch beside
 * the card — or anywhere on a toast that is leaving — is handed on to the
 * window that would have had it with no toast up: a sheet or dialog open over
 * the activity, or the activity itself.
 */
@SuppressLint("ViewConstructor", "ClickableViewAccessibility")
class ToastController(
  private val activity: Activity,
  config: ToastConfig,
  private val delegate: ToastControllerDelegate,
) {
  private enum class Phase { ENTERING, SHOWN, EXITING }

  private val density = activity.resources.displayMetrics.density
  private fun dp(value: Float): Int = (value * density).toInt()

  var config: ToastConfig = config
    private set
  val id: String get() = config.id
  val isExiting: Boolean get() = phase == Phase.EXITING

  /**
   * Set once a new toast takes this one's id while it is still leaving: the
   * id lives on in the new one, so this one's remaining events are not sent.
   */
  var isSilenced = false

  private var phase = Phase.ENTERING
  private var dismissReason: ToastDismissReason? = null
  private val windowManager = activity.windowManager
  private val handler = Handler(Looper.getMainLooper())

  val card = ToastCardView(activity)
  private val root = RootLayout()
  private val params = WindowManager.LayoutParams(
    WindowManager.LayoutParams.MATCH_PARENT,
    WindowManager.LayoutParams.WRAP_CONTENT,
    WindowManager.LayoutParams.TYPE_APPLICATION,
    WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
      WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
      WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS or
      WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED,
    PixelFormat.TRANSLUCENT,
  )
  private var attached = false

  /** Distance of the window from the screen edge, as currently placed. */
  private var edge = 0

  private val slideAnimator = ToastAnimator.spring(400f, 0.8f) { setInOut(it) }
  private val fadeAnimator = ToastAnimator.tween(200, ToastAnimator.Curve.DECELERATE) { card.alpha = it }
  private val edgeAnimator = ToastAnimator.spring(900f, 1f) {
    edge = it.toInt()
    placeWindow()
  }
  private val swipeAnimator = ToastAnimator.tween(200, ToastAnimator.Curve.ACCELERATE_DECELERATE) { card.translationX = it }
  private val swipeOutAnimator = ToastAnimator.tween(200, ToastAnimator.Curve.ACCELERATE) { card.translationX = it }
  private val flingAnimator = ToastAnimator.spring(100f, 1f) { card.translationX = it }
  private val pressAnimator = ToastAnimator.tween(80, ToastAnimator.Curve.ACCELERATE_DECELERATE) { setScale(it) }
  private val releaseAnimator = ToastAnimator.tween(350, ToastAnimator.Curve.OVERSHOOT) { setScale(it) }

  private var inOut = 0f
  private var canHide = false
  private val hideRunnable = Runnable { delegate.requestDismiss(this, ToastDismissReason.TIMEOUT) }

  init {
    card.apply(config)
    card.onAction = { actionTapped() }
    card.onClose = { delegate.requestDismiss(this, ToastDismissReason.CLOSE) }
    root.addView(card)

    // An application window takes the activity's token. The decor view's window token
    // only identifies a sub-window's parent, and adding with it fails with BadTokenException.
    params.token = activity.window.attributes.token
    params.windowAnimations = 0
    params.title = WINDOW_TITLE
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      params.fitInsetsTypes = 0
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      params.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
    }
    edge = delegate.edgeOffset(config)
    applyGravity()
  }

  private fun applyGravity() {
    params.gravity = (if (config.position == ToastConfig.Position.BOTTOM) Gravity.BOTTOM else Gravity.TOP) or
      Gravity.CENTER_HORIZONTAL
    params.y = edge
  }

  private fun placeWindow() {
    params.y = edge
    if (attached) windowManager.updateViewLayout(root, params)
  }

  // MARK: Layout

  /** The window's content: the card, centred, with the insets around it. */
  private inner class RootLayout : FrameLayout(activity) {
    private val gestures = GestureDetector(activity, Gestures()).apply { setIsLongpressEnabled(false) }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
      val width = MeasureSpec.getSize(widthMeasureSpec)
      val cardWidth = min(width - dp(ToastMetrics.HORIZONTAL_INSET * 2), dp(ToastMetrics.MAX_WIDTH))
      card.measure(
        MeasureSpec.makeMeasureSpec(cardWidth, MeasureSpec.EXACTLY),
        MeasureSpec.makeMeasureSpec(0, MeasureSpec.UNSPECIFIED),
      )
      setMeasuredDimension(width, card.measuredHeight + dp(ToastMetrics.VERTICAL_INSET * 2))
    }

    override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
      val x = (right - left - card.measuredWidth) / 2
      val y = dp(ToastMetrics.VERTICAL_INSET)
      card.layout(x, y, x + card.measuredWidth, y + card.measuredHeight)
    }

    /**
     * The window a gesture that began off the card belongs to, picked at its
     * first touch and kept to its end; `null` while the card has the gesture.
     */
    private var forwardTarget: View? = null

    override fun dispatchTouchEvent(event: MotionEvent): Boolean {
      if (event.actionMasked == MotionEvent.ACTION_DOWN) {
        val offCard = phase == Phase.EXITING || !inCard(event.x, event.y)
        forwardTarget = if (offCard) windowBelow(event.rawX, event.rawY) else null
      }
      val target = forwardTarget ?: return super.dispatchTouchEvent(event)
      forwardTo(target, event)
      if (event.actionMasked == MotionEvent.ACTION_UP || event.actionMasked == MotionEvent.ACTION_CANCEL) {
        forwardTarget = null
      }
      return true
    }

    override fun onTouchEvent(event: MotionEvent): Boolean = handleTouch(event, gestures)
  }

  private val rootOnScreen = IntArray(2)
  private val targetOnScreen = IntArray(2)
  private val targetFrame = Rect()

  /**
   * The app window just beneath this toast that takes a touch at this point
   * on screen: the topmost one under it that is showing, takes touches, and
   * either covers the point or, as a modal dialog does, takes every touch.
   *
   * Handing everything to the activity sent a touch beside the card past an
   * open sheet or dialog to the screen behind it. Windows are listed in the
   * order they were added, which for the app's own windows is their order on
   * screen. Before Android 10 they can't be listed, and the activity has it.
   */
  private fun windowBelow(screenX: Float, screenY: Float): View {
    val activityWindow = activity.window.decorView
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return activityWindow
    val windows = WindowInspector.getGlobalWindowViews()
    val own = windows.indexOf(root)
    for (index in own - 1 downTo 0) {
      val window = windows[index]
      val params = window.layoutParams as? WindowManager.LayoutParams ?: continue
      if (!window.isShown || params.title?.toString() == WINDOW_TITLE) continue
      if (params.flags and WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE != 0) continue
      val takesEveryTouch = params.flags and WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL == 0
      window.getGlobalVisibleRect(targetFrame)
      if (takesEveryTouch || targetFrame.contains(screenX.toInt(), screenY.toInt())) return window
    }
    return activityWindow
  }

  /** Replays a touch on another window, at the same point on screen. */
  private fun forwardTo(target: View, event: MotionEvent) {
    // Closed part way through the gesture: the rest of it has nowhere to go.
    if (!target.isAttachedToWindow) return
    root.getLocationOnScreen(rootOnScreen)
    target.getLocationOnScreen(targetOnScreen)
    val moved = MotionEvent.obtain(event)
    moved.offsetLocation(
      (rootOnScreen[0] - targetOnScreen[0]).toFloat(),
      (rootOnScreen[1] - targetOnScreen[1]).toFloat(),
    )
    // A window's root hands the touch to its activity or dialog first, as a
    // touch arriving from the system would.
    target.dispatchTouchEvent(moved)
    moved.recycle()
  }

  /** How far the card travels to be wholly past the edge: the window's height. */
  private val travel: Float get() = (card.measuredHeight + dp(ToastMetrics.VERTICAL_INSET * 2)).toFloat()

  private fun setInOut(value: Float) {
    inOut = value
    card.translationY = if (config.position == ToastConfig.Position.BOTTOM) value else -value
  }

  private fun setScale(value: Float) {
    card.scaleX = value
    card.scaleY = value
  }

  /** The edge moved — the keyboard, or the inset. Follows it on a stiff spring that does not bounce. */
  fun updateEdge(animated: Boolean) {
    val target = delegate.edgeOffset(config)
    if (target == edge && !edgeAnimator.isRunning) return
    if (animated && attached && phase != Phase.EXITING) {
      if (edgeAnimator.isRunning) edgeAnimator.retarget(target.toFloat())
      else edgeAnimator.start(edge.toFloat(), target.toFloat())
    } else {
      edgeAnimator.cancel()
      edge = target
      placeWindow()
    }
  }

  // MARK: Arrival and departure

  fun enter(reduceMotion: Boolean) {
    windowManager.addView(root, params)
    attached = true
    delegate.emit(this, "show")
    root.announceForAccessibility(config.announcement)

    // The travel is the card's height, which is known after the first layout.
    card.alpha = 0f
    root.post {
      if (phase != Phase.ENTERING) return@post
      if (config.iconAnimated && config.icon != null) card.iconView.playEntrance()
      if (reduceMotion) {
        setInOut(0f)
        fadeAnimator.start(0f, 1f) { finished -> if (finished) didEnter() }
      } else {
        card.alpha = 1f
        setInOut(travel)
        slideAnimator.start(travel, 0f) { finished -> if (finished) didEnter() }
      }
    }
  }

  private fun didEnter() {
    if (phase != Phase.ENTERING) return
    phase = Phase.SHOWN
    if (!pressed) setCanHide(true)
  }

  /** Leaves. Animated, it slides back past the edge; otherwise it is simply gone. */
  fun exit(reason: ToastDismissReason, animated: Boolean, reduceMotion: Boolean) {
    if (phase == Phase.EXITING) return
    phase = Phase.EXITING
    dismissReason = reason
    setCanHide(false)
    card.iconView.stopEntrance()
    pressAnimator.cancel()
    releaseAnimator.cancel()
    edgeAnimator.cancel()

    if (!animated || !attached) {
      finish()
      return
    }
    if (reduceMotion) {
      fadeAnimator.start(card.alpha, 0f) { finish() }
      return
    }
    val velocity = if (slideAnimator.isRunning) slideAnimator.velocity else 0f
    slideAnimator.start(inOut, travel, velocity) { finish() }
  }

  private fun finish() {
    slideAnimator.cancel()
    fadeAnimator.cancel()
    swipeAnimator.cancel()
    swipeOutAnimator.cancel()
    flingAnimator.cancel()
    handler.removeCallbacks(hideRunnable)
    if (attached) {
      attached = false
      runCatching { windowManager.removeViewImmediate(root) }
    }
    delegate.emit(this, "dismiss", mapOf("reason" to (dismissReason ?: ToastDismissReason.PROGRAMMATIC).value))
    delegate.didFinish(this)
  }

  /** New content for the same toast, faded in over the old. */
  fun update(next: ToastConfig) {
    val previousIcon = config.icon
    config = next
    card.apply(next)
    applyGravity()
    if (next.iconAnimated && next.icon != null && next.icon != previousIcon) card.iconView.playEntrance()
    for (i in 0 until card.childCount) {
      val child = card.getChildAt(i)
      if (child === card.iconView) continue
      child.alpha = 0f
      child.animate().alpha(1f).setDuration(200).start()
    }
    root.announceForAccessibility(next.announcement)

    // The new duration counts from now.
    if (canHide) {
      setCanHide(false)
      setCanHide(true)
    }
    updateEdge(true)
  }

  // MARK: Auto-hide

  /** Runs the clock only while the toast is settled and untouched. */
  private fun setCanHide(value: Boolean) {
    val next = value && phase == Phase.SHOWN
    if (next == canHide) return
    canHide = next
    handler.removeCallbacks(hideRunnable)
    if (next && config.duration >= 0) handler.postDelayed(hideRunnable, config.duration)
  }

  private fun actionTapped() {
    if (phase == Phase.EXITING) return
    delegate.emit(this, "action")
    if (config.actionDismisses) delegate.requestDismiss(this, ToastDismissReason.ACTION)
  }

  // MARK: Touch — as a toast is dragged aside or tapped

  private val touchSlop = ViewConfiguration.get(activity).scaledTouchSlop
  private var pressed = false
  private var wasCanHide = false
  private var scrolling = false
  private var hideAnimationRunning = false
  private var dragX = 0f
  private var tx = 0f
  private var ty = 0f

  private val swipeWidth: Float get() = root.width.toFloat()

  private inner class Gestures : GestureDetector.SimpleOnGestureListener() {
    override fun onDown(e: MotionEvent): Boolean = !hideAnimationRunning

    override fun onScroll(e1: MotionEvent?, e2: MotionEvent, distanceX: Float, distanceY: Float): Boolean {
      tx += distanceX
      ty += distanceY
      if (hypot(tx, ty) > touchSlop) scrolling = true
      if (!wasCanHide || !config.swipeToDismiss) return false
      dragX -= distanceX
      card.translationX = dragX
      return true
    }

    override fun onFling(e1: MotionEvent?, e2: MotionEvent, velocityX: Float, velocityY: Float): Boolean {
      if (!wasCanHide || !config.swipeToDismiss || abs(velocityX) <= FLING_VELOCITY) return false
      val width = swipeWidth
      hideAnimationRunning = true
      // Thrown off-screen: a slow, undamped spring toward twice the width, cut off once past it.
      flingAnimator.shouldStop = { abs(it) > width }
      flingAnimator.start(card.translationX, sign(velocityX) * width * 2, velocityX) {
        delegate.requestDismiss(this@ToastController, ToastDismissReason.SWIPE)
      }
      return true
    }
  }

  /** Whether a point in the window is on the card where it is drawn, swiped aside or not. */
  private fun inCard(x: Float, y: Float): Boolean {
    val cardX = x - card.translationX
    val cardY = y - card.translationY
    return cardX >= card.left && cardX < card.right && cardY >= card.top && cardY < card.bottom
  }

  private fun handleTouch(event: MotionEvent, gestures: GestureDetector): Boolean {
    if (phase == Phase.EXITING) return false
    if (!pressed && !inCard(event.x, event.y)) return false

    gestures.onTouchEvent(event)
    when (event.actionMasked) {
      MotionEvent.ACTION_DOWN -> if (!pressed && !hideAnimationRunning) {
        swipeAnimator.cancel()
        tx = 0f
        ty = 0f
        scrolling = false
        dragX = card.translationX
        wasCanHide = phase == Phase.SHOWN
        pressed = true
        setCanHide(false)
        if (config.pressable) {
          releaseAnimator.cancel()
          pressAnimator.start(card.scaleX, PRESSED_SCALE)
        }
      }

      MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> if (pressed) {
        pressed = false
        var hidden = hideAnimationRunning
        if (!hideAnimationRunning) {
          val translation = card.translationX
          if (abs(translation) > swipeWidth / 3f) {
            hideAnimationRunning = true
            hidden = true
            swipeOutAnimator.start(translation, sign(translation) * swipeWidth) { finished ->
              if (finished) delegate.requestDismiss(this, ToastDismissReason.SWIPE)
            }
          } else if (translation != 0f) {
            swipeAnimator.start(translation, 0f)
          }
        }

        if (config.pressable) {
          pressAnimator.cancel()
          releaseAnimator.start(card.scaleX, 1f)
        }

        val tapped = !hidden && event.actionMasked == MotionEvent.ACTION_UP && !scrolling &&
          config.pressable && inCard(event.x, event.y)
        if (tapped) {
          delegate.emit(this, "press")
          if (config.dismissOnPress) {
            delegate.requestDismiss(this, ToastDismissReason.PRESS)
            return true
          }
        }
        if (!hidden) setCanHide(true)
      }
    }
    return true
  }

  /** Removes the window now, without a word to JavaScript beyond the dismiss. */
  fun tearDown() {
    if (phase != Phase.EXITING) {
      phase = Phase.EXITING
      dismissReason = ToastDismissReason.PROGRAMMATIC
    }
    finish()
  }

  private companion object {
    const val PRESSED_SCALE = 0.98f
    /** px/s, as the platform's gesture detector reports it. */
    const val FLING_VELOCITY = 2000f
    /** Every toast's window carries it, so a touch is never handed from one toast to another. */
    const val WINDOW_TITLE = "XyneToast"
  }
}
