package expo.modules.xyneblur

import android.content.Context
import android.graphics.Canvas
import android.graphics.RenderNode
import android.os.Build
import android.view.View
import android.view.ViewGroup
import android.view.ViewTreeObserver
import android.widget.ScrollView
import com.facebook.react.uimanager.PointerEvents
import com.facebook.react.uimanager.ReactPointerEventsView
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView
import java.lang.ref.WeakReference

/**
 * Wraps the content a blur surface shows through — a screen's list.
 *
 * While drawing, it records its children into its own `RenderNode` and then
 * draws that node to the screen. A surface draws the same node again, shrunk
 * and blurred. Nothing is copied: a node is a list of drawing commands that
 * points at its children's nodes, so when a row scrolls or changes, the
 * renderer redraws the blurred copy from the new content without this view
 * or the surface doing anything.
 *
 * Dimezis' BlurView (`BlurTarget`) works the same way.
 *
 * A surface must never sit inside the target it blurs: it would be drawing a
 * node that contains itself.
 */
class XyneBlurTargetView(context: Context, appContext: AppContext) :
  ExpoView(context, appContext),
  ReactPointerEventsView {
  /**
   * A wrapper, never a touch's target itself: its children take touches, and
   * where none is hit the touch goes on to what lies under it. A target laid
   * over a screen (its title, say) then leaves the buttons and rows beneath
   * it working.
   */
  override val pointerEvents: PointerEvents = PointerEvents.BOX_NONE

  /** Null before API 31, where there is no blur to feed. */
  internal val renderNode: RenderNode? =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) RenderNode("XyneBlurTarget") else null

  override fun dispatchDraw(canvas: Canvas) {
    val node = renderNode
    if (node == null || !canvas.isHardwareAccelerated) {
      super.dispatchDraw(canvas)
      return
    }
    node.setPosition(0, 0, width, height)
    val recording = node.beginRecording()
    try {
      super.dispatchDraw(recording)
    } finally {
      node.endRecording()
    }
    canvas.drawRenderNode(node)
  }

  /**
   * The list inside, whose scroll a surface keeps its capture lined up with.
   * Looked for again after a layout, and only while there is none: a list
   * mounts after its target, and a screen without one should not be searched
   * every frame.
   */
  private var scroller: View? = null
  private var scrollerStale = true
  private val layoutListener = ViewTreeObserver.OnGlobalLayoutListener { scrollerStale = true }

  /** How far the list inside has scrolled down, in px; 0 when there is none. */
  internal val contentScrollY: Int
    get() {
      val current = scroller
      if (current == null || !current.isAttachedToWindow) {
        if (current != null || scrollerStale) {
          scroller = findScroller(this)
          scrollerStale = false
        }
      }
      return scroller?.scrollY ?: 0
    }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    BlurTargets.add(this)
    viewTreeObserver.addOnGlobalLayoutListener(layoutListener)
    scrollerStale = true
  }

  override fun onDetachedFromWindow() {
    viewTreeObserver.removeOnGlobalLayoutListener(layoutListener)
    scroller = null
    BlurTargets.remove(this)
    super.onDetachedFromWindow()
  }

  private companion object {
    /** The outermost vertical scroll view inside [root]: React Native's lists are ScrollViews. */
    fun findScroller(root: ViewGroup): View? {
      val queue = ArrayDeque<View>()
      for (index in 0 until root.childCount) queue.addLast(root.getChildAt(index))
      while (queue.isNotEmpty()) {
        val view = queue.removeFirst()
        if (view is ScrollView) return view
        if (view is ViewGroup) {
          for (index in 0 until view.childCount) queue.addLast(view.getChildAt(index))
        }
      }
      return null
    }
  }
}

/**
 * Every target currently on screen.
 *
 * A surface does not name its target; it draws whichever targets lie behind it.
 * That is what lets the bottom bar, which lives outside every screen, blur the
 * screen that happens to be showing. Weak, so a target dropped without a detach
 * cannot leak.
 */
internal object BlurTargets {
  // Readable from `forEach`, which is inline so a surface can walk the targets
  // every frame without allocating a lambda.
  @PublishedApi
  internal val targets = ArrayList<WeakReference<XyneBlurTargetView>>()

  fun add(target: XyneBlurTargetView) {
    targets.removeAll { it.get() == null || it.get() === target }
    targets.add(WeakReference(target))
  }

  fun remove(target: XyneBlurTargetView) {
    targets.removeAll { it.get() == null || it.get() === target }
  }

  inline fun forEach(block: (XyneBlurTargetView) -> Unit) {
    for (index in targets.indices) {
      targets[index].get()?.let(block)
    }
  }
}
