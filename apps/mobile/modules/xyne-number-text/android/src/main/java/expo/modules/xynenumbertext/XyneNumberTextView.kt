package expo.modules.xynenumbertext

import android.animation.Animator
import android.animation.AnimatorListenerAdapter
import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import android.os.Build
import android.text.Layout
import android.text.StaticLayout
import android.text.TextPaint
import android.view.animation.AccelerateDecelerateInterpolator
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView
import java.util.Locale
import kotlin.math.ceil

/**
 * A number that rolls the digits that change, as Telegram counts the chats
 * selected in its chat list.
 *
 * A port of Telegram's `NumberTextView`, kept line for line so it moves the
 * same way: each character is its own layout, characters that stay the same
 * keep still, and each one that changes slides a full line out while its
 * replacement slides a full line in, the two cross-fading. Going up, the old
 * digit falls and the new one drops in from above; going down, the reverse.
 * 150ms, accelerate-decelerate — `ObjectAnimator`'s default, which Telegram
 * leaves in place.
 *
 * Drawn on the native UI thread, frame by frame, by a `ValueAnimator`: nothing
 * waits on JavaScript once the value is set.
 *
 * Props arrive one at a time; `applyProps` runs once they have all landed, so
 * a new size and a new value in the same render read as one change.
 */
class XyneNumberTextView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val density = resources.displayMetrics.density

  private var letters = ArrayList<StaticLayout>()
  private var oldLetters = ArrayList<StaticLayout?>()
  private val textPaint = TextPaint(Paint.ANTI_ALIAS_FLAG)
  private var animator: ValueAnimator? = null
  private var progress = 0.0f
  private var currentNumber = 1
  private var addNumber = false
  private var center = false
  private var textWidth = 0f
  private var oldTextWidth = 0f

  /** The colour's own alpha, which Telegram's opaque colours never needed: the fades scale it. */
  private var colorAlpha = 255

  // Props as set, applied together in `applyProps`.
  private var pendingValue: Int? = null
  private var hasShownValue = false
  private var animatedProp = true
  private var fontSizeDp = DEFAULT_FONT_SIZE
  private var fontWeight = DEFAULT_FONT_WEIGHT
  private var hashPrefix = false
  private var maxValue: Int? = null
  private var typographyChanged = true

  init {
    // A `LinearLayout` draws nothing of its own unless asked to.
    setWillNotDraw(false)
  }

  fun setValue(value: Int) {
    pendingValue = value
  }

  fun setAnimated(animated: Boolean) {
    animatedProp = animated
  }

  fun setFontSize(size: Float) {
    if (size == fontSizeDp) return
    fontSizeDp = size
    typographyChanged = true
  }

  fun setFontWeight(weight: Int) {
    if (weight == fontWeight) return
    fontWeight = weight
    typographyChanged = true
  }

  fun setHashPrefix(enabled: Boolean) {
    if (enabled == hashPrefix) return
    hashPrefix = enabled
    typographyChanged = true
  }

  /** Above `max` the number reads `max+`, as a badge caps at 99+. Not in Telegram's view. */
  fun setMax(max: Int?) {
    if (max == maxValue) return
    maxValue = max
    typographyChanged = true
  }

  fun setCenterAlign(center: Boolean) {
    if (this.center == center) return
    this.center = center
    invalidate()
  }

  fun setTextColor(value: Int) {
    textPaint.color = value
    colorAlpha = Color.alpha(value)
    invalidate()
  }

  /**
   * After every batch of props. A change of type rebuilds the characters in
   * place, as Telegram's `setTextSize` and `setTypeface` do; then the value is
   * set, animated only once one has been shown — the first one simply appears,
   * as the count does when Telegram's selection header opens.
   */
  fun applyProps() {
    if (typographyChanged) {
      typographyChanged = false
      // Exact rather than Telegram's rounded-up dp, so it measures as React
      // Native's text of the same size does.
      textPaint.textSize = density * fontSizeDp
      textPaint.typeface = typefaceFor(fontWeight)
      addNumber = hashPrefix
      oldLetters.clear()
      letters.clear()
      setNumber(currentNumber, false)
    }
    val value = pendingValue ?: return
    setNumber(value, animatedProp && hasShownValue)
    hasShownValue = true
  }

  private fun setNumber(number: Int, animated: Boolean) {
    // The text, not the number: two numbers past `max` read the same, and
    // neither rolls. Still the later one is the one compared against next.
    if (format(currentNumber) == format(number) && animated) {
      currentNumber = number
      return
    }
    animator?.let {
      it.cancel()
      animator = null
    }
    oldLetters.clear()
    oldLetters.addAll(letters)
    letters.clear()
    val oldText = format(currentNumber)
    val text = format(number)
    val forwardAnimation = if (addNumber) number < currentNumber else number > currentNumber
    var replace = false
    textWidth = textPaint.measureText(text)
    oldTextWidth = textPaint.measureText(oldText)
    if (center) {
      if (textWidth != oldTextWidth) {
        replace = true
      }
    }

    currentNumber = number
    progress = 0f
    for (a in text.indices) {
      val ch = text.substring(a, a + 1)
      val oldCh = if (oldLetters.isNotEmpty() && a < oldText.length) oldText.substring(a, a + 1) else null
      if (!replace && oldCh != null && oldCh == ch) {
        letters.add(oldLetters[a]!!)
        oldLetters[a] = null
      } else {
        if (replace && oldCh == null) {
          oldLetters.add(makeLayout("", 0))
        }
        letters.add(makeLayout(ch, ceil(textPaint.measureText(ch)).toInt()))
      }
    }
    if (animated && oldLetters.isNotEmpty()) {
      animator =
        ValueAnimator.ofFloat(if (forwardAnimation) -1f else 1f, 0f).apply {
          duration = if (addNumber) 180 else 150
          interpolator = AccelerateDecelerateInterpolator()
          addUpdateListener {
            progress = it.animatedValue as Float
            invalidate()
          }
          addListener(
            object : AnimatorListenerAdapter() {
              override fun onAnimationEnd(animation: Animator) {
                animator = null
                oldLetters.clear()
              }
            }
          )
          start()
        }
    }
    invalidate()
  }

  override fun onDraw(canvas: Canvas) {
    if (letters.isEmpty()) {
      return
    }
    val height = letters[0].height.toFloat()
    val translationHeight = if (addNumber) dp(4f).toFloat() else height

    var x = 0f
    var oldDx = 0f
    if (center) {
      x = (measuredWidth - textWidth) / 2f
      oldDx = (measuredWidth - oldTextWidth) / 2f - x
    }
    canvas.save()
    canvas.translate(paddingLeft + x, (measuredHeight - height) / 2)
    val count = maxOf(letters.size, oldLetters.size)
    for (a in 0 until count) {
      canvas.save()
      val old = if (a < oldLetters.size) oldLetters[a] else null
      val layout = if (a < letters.size) letters[a] else null
      if (progress > 0) {
        if (old != null) {
          setTextAlpha(progress)
          canvas.save()
          canvas.translate(oldDx, (progress - 1.0f) * translationHeight)
          old.draw(canvas)
          canvas.restore()
          if (layout != null) {
            setTextAlpha(1.0f - progress)
            canvas.translate(0f, progress * translationHeight)
          }
        } else {
          setTextAlpha(1f)
        }
      } else if (progress < 0) {
        if (old != null) {
          setTextAlpha(-progress)
          canvas.save()
          canvas.translate(oldDx, (1.0f + progress) * translationHeight)
          old.draw(canvas)
          canvas.restore()
        }
        if (layout != null) {
          if (a == count - 1 || old != null) {
            setTextAlpha(1.0f + progress)
            canvas.translate(0f, progress * translationHeight)
          } else {
            setTextAlpha(1f)
          }
        }
      } else if (layout != null) {
        setTextAlpha(1f)
      }
      layout?.draw(canvas)
      canvas.restore()
      canvas.translate(layout?.getLineWidth(0) ?: (old!!.getLineWidth(0) + dp(1f)), 0f)
      if (layout != null && old != null) {
        oldDx += old.getLineWidth(0) - layout.getLineWidth(0)
      }
    }
    canvas.restore()
  }

  /** Telegram's `"%d"` or `"#%d"`, capped at `max`. */
  private fun format(number: Int): String {
    val max = maxValue
    val digits =
      if (max != null && number > max) String.format(Locale.US, "%d+", max)
      else String.format(Locale.US, "%d", number)
    return if (addNumber) "#$digits" else digits
  }

  /** A view that leaves mid-roll would otherwise come back with the old digits still on it. */
  override fun onDetachedFromWindow() {
    super.onDetachedFromWindow()
    animator?.end()
  }

  /** Telegram's `textPaint.setAlpha(255 * f)`, scaled by the colour's own alpha. */
  private fun setTextAlpha(fraction: Float) {
    textPaint.alpha = (colorAlpha * fraction).toInt()
  }

  private fun makeLayout(text: String, width: Int): StaticLayout =
    StaticLayout.Builder.obtain(text, 0, text.length, textPaint, width)
      .setAlignment(Layout.Alignment.ALIGN_NORMAL)
      .setLineSpacing(0.0f, 1.0f)
      .setIncludePad(false)
      .build()

  /** Telegram's `AndroidUtilities.dp`: rounded up, and zero stays zero. */
  private fun dp(value: Float): Int = if (value == 0f) 0 else ceil(density * value).toInt()

  companion object {
    const val DEFAULT_FONT_SIZE = 18f

    /** Telegram's `AndroidUtilities.bold()` is medium, not bold. */
    const val DEFAULT_FONT_WEIGHT = 500

    fun typefaceFor(weight: Int): Typeface =
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
        Typeface.create(Typeface.DEFAULT, weight, false)
      } else {
        when {
          weight >= 600 -> Typeface.DEFAULT_BOLD
          weight >= 500 -> Typeface.create("sans-serif-medium", Typeface.NORMAL)
          else -> Typeface.DEFAULT
        }
      }
  }
}
