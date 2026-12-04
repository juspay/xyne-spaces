package expo.modules.xynetoast

import android.annotation.SuppressLint
import android.content.Context
import android.content.res.ColorStateList
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.text.SpannableString
import android.text.Spanned
import android.text.TextUtils
import android.text.style.StyleSpan
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.ProgressBar
import android.widget.TextView
import androidx.core.graphics.PathParser
import java.net.URL
import java.util.concurrent.Executors
import kotlin.math.max

/** Metrics of the card, in dp. */
object ToastMetrics {
  const val HORIZONTAL_INSET = 16f
  const val VERTICAL_INSET = 8f
  const val CORNER_RADIUS = 16f
  const val MIN_HEIGHT = 48f
  const val MAX_WIDTH = 480f

  const val ICON_SLOT_WIDTH = 56f
  const val ICON_SLOT_HEIGHT = 48f
  const val ICON_SIZE = 26f
  const val IMAGE_SIZE = 30f

  const val TEXT_START_WITH_ICON = 56f
  const val TWO_LINE_TEXT_START = 14f
  const val SINGLE_TEXT_START = 16f
  const val TWO_LINE_TEXT_END = 12f
  const val SINGLE_TEXT_END = 16f
  const val TEXT_VERTICAL_MARGIN = 8f

  const val ACTION_FONT_SIZE = 14f
  const val ACTION_PADDING_H = 12f
  const val ACTION_PADDING_V = 8f
  const val ACTION_MARGIN = 8f
  /** How much of the action's width the text may run under: its outer margin. */
  const val ACTION_OVERLAP = 12f

  const val CLOSE_SLOT_WIDTH = 44f
  const val CLOSE_GLYPH = 18f
}

private val imageLoader = Executors.newSingleThreadExecutor()

/** The icon slot: a vector glyph, a spinner, or an image. */
@SuppressLint("ViewConstructor")
class ToastIconView(context: Context) : FrameLayout(context) {
  private val density = resources.displayMetrics.density
  private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    strokeCap = Paint.Cap.ROUND
    strokeJoin = Paint.Join.ROUND
  }
  private var vectorPaths: List<Path> = emptyList()
  private var viewBox = 24f
  private var strokeWidth = 2f

  private var spinner: ProgressBar? = null
  private var imageView: ImageView? = null
  private var generation = 0

  private var popScale: ToastAnimator? = null
  private var popAlpha: ToastAnimator? = null

  init {
    setWillNotDraw(false)
  }

  fun configure(icon: ToastConfig.Icon, color: Int) {
    reset()
    when (icon) {
      is ToastConfig.Icon.Vector -> {
        vectorPaths = icon.paths.mapNotNull { runCatching { PathParser.createPathFromPathData(it) }.getOrNull() }
        viewBox = icon.viewBox
        strokeWidth = icon.strokeWidth
        paint.color = color
        paint.style = if (icon.fill) Paint.Style.FILL else Paint.Style.STROKE
      }
      ToastConfig.Icon.Spinner -> {
        val size = (24 * density).toInt()
        spinner = ProgressBar(context).apply {
          isIndeterminate = true
          indeterminateTintList = ColorStateList.valueOf(color)
        }
        addView(spinner, LayoutParams(size, size, Gravity.CENTER))
      }
      is ToastConfig.Icon.Image -> {
        val size = (ToastMetrics.IMAGE_SIZE * density).toInt()
        val view = ImageView(context).apply {
          scaleType = ImageView.ScaleType.CENTER_CROP
          clipToOutline = true
          background = GradientDrawable().apply {
            cornerRadius = if (icon.circle) size / 2f else 6 * density
            setColor(Color.TRANSPARENT)
          }
          if (icon.tint) imageTintList = ColorStateList.valueOf(color)
        }
        imageView = view
        addView(view, LayoutParams(size, size, Gravity.CENTER))
        load(icon.uri, view)
      }
    }
    invalidate()
  }

  private fun reset() {
    generation += 1
    vectorPaths = emptyList()
    removeAllViews()
    spinner = null
    imageView = null
  }

  private fun load(uri: String, into: ImageView) {
    val token = generation
    val main = Handler(Looper.getMainLooper())
    imageLoader.execute {
      val bitmap = runCatching {
        val parsed = Uri.parse(uri)
        when (parsed.scheme) {
          "http", "https" -> URL(uri).openStream().use { BitmapFactory.decodeStream(it) }
          "file" -> BitmapFactory.decodeFile(parsed.path)
          else -> context.contentResolver.openInputStream(parsed)?.use { BitmapFactory.decodeStream(it) }
        }
      }.getOrNull() ?: return@execute
      main.post { if (token == generation) into.setImageBitmap(bitmap) }
    }
  }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    if (vectorPaths.isEmpty()) return
    val size = ToastMetrics.ICON_SIZE * density
    val scale = size / viewBox
    paint.strokeWidth = strokeWidth
    canvas.save()
    canvas.translate((width - size) / 2f, (height - size) / 2f)
    canvas.scale(scale, scale)
    for (path in vectorPaths) canvas.drawPath(path, paint)
    canvas.restore()
  }

  /** The icon's entrance, as the toast arrives: it springs up from half size while fading in. */
  fun playEntrance() {
    alpha = 0f
    scaleX = 0.5f
    scaleY = 0.5f
    popAlpha = ToastAnimator.tween(150, ToastAnimator.Curve.DECELERATE) { alpha = it }.also { it.start(0f, 1f) }
    popScale = ToastAnimator.spring(500f, 0.5f, ToastAnimator.Precision.SCALE) {
      scaleX = it
      scaleY = it
    }.also { it.start(0.5f, 1f) }
  }

  fun stopEntrance() {
    popAlpha?.cancel()
    popScale?.cancel()
    alpha = 1f
    scaleX = 1f
    scaleY = 1f
  }
}

/** The dismiss cross. */
@SuppressLint("ViewConstructor")
private class CloseGlyphView(context: Context) : View(context) {
  private val density = resources.displayMetrics.density
  val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    style = Paint.Style.STROKE
    strokeWidth = 2 * density
    strokeCap = Paint.Cap.ROUND
  }

  override fun onDraw(canvas: Canvas) {
    val half = ToastMetrics.CLOSE_GLYPH * density / 2
    val cx = width / 2f
    val cy = height / 2f
    canvas.drawLine(cx - half, cy - half, cx + half, cy + half, paint)
    canvas.drawLine(cx + half, cy - half, cx - half, cy + half, paint)
  }
}

/**
 * The toast's card: background, icon, text and buttons, laid out by hand.
 *
 * One text style with a single line of copy (15sp), and another with a title
 * over a description (14sp medium over 13sp). The action sits at the trailing
 * edge, vertically centred, and the text may run under its outer margin.
 */
@SuppressLint("ViewConstructor")
class ToastCardView(context: Context) : ViewGroup(context) {
  private val density = resources.displayMetrics.density
  private fun dp(value: Float): Int = (value * density).toInt()

  val iconView = ToastIconView(context)
  private val titleView = TextView(context)
  private val descriptionView = TextView(context)
  private val actionView = TextView(context)
  private val closeView = CloseGlyphView(context)
  private val background = GradientDrawable().apply { cornerRadius = ToastMetrics.CORNER_RADIUS * density }

  var config: ToastConfig? = null
    private set

  var onAction: (() -> Unit)? = null
  var onClose: (() -> Unit)? = null

  init {
    setBackground(background)
    listOf(titleView, descriptionView).forEach {
      it.ellipsize = TextUtils.TruncateAt.END
      it.includeFontPadding = false
    }
    actionView.apply {
      setTextSize(TypedValue.COMPLEX_UNIT_DIP, ToastMetrics.ACTION_FONT_SIZE)
      typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
      setPadding(
        dp(ToastMetrics.ACTION_PADDING_H),
        dp(ToastMetrics.ACTION_PADDING_V),
        dp(ToastMetrics.ACTION_PADDING_H),
        dp(ToastMetrics.ACTION_PADDING_V),
      )
      maxLines = 1
      isClickable = true
      setOnClickListener { onAction?.invoke() }
    }
    closeView.apply {
      isClickable = true
      contentDescription = "Dismiss"
      setOnClickListener { onClose?.invoke() }
    }
    addView(iconView)
    addView(titleView)
    addView(descriptionView)
    addView(actionView)
    addView(closeView)
  }

  fun apply(config: ToastConfig) {
    this.config = config
    background.setColor(config.colors.background)

    if (config.icon != null) {
      iconView.visibility = VISIBLE
      iconView.configure(config.icon, config.colors.icon)
    } else {
      iconView.visibility = GONE
    }

    if (config.isTwoLine) {
      titleView.setTextSize(TypedValue.COMPLEX_UNIT_DIP, 14f)
      titleView.typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
      titleView.text = config.title
      titleView.setTextColor(config.colors.title)
      titleView.maxLines = config.titleLines
      descriptionView.visibility = VISIBLE
      descriptionView.setTextSize(TypedValue.COMPLEX_UNIT_DIP, 13f)
      descriptionView.typeface = Typeface.SANS_SERIF
      descriptionView.text = styled(config.description ?: "", config.descriptionBold)
      descriptionView.setTextColor(config.colors.description)
      descriptionView.maxLines = config.descriptionLines
    } else {
      titleView.setTextSize(TypedValue.COMPLEX_UNIT_DIP, 15f)
      titleView.typeface = Typeface.SANS_SERIF
      titleView.text = config.title ?: styled(config.description ?: "", config.descriptionBold)
      titleView.setTextColor(config.colors.title)
      titleView.maxLines = if (config.title != null) config.titleLines else config.descriptionLines
      descriptionView.visibility = GONE
    }

    if (config.actionLabel != null) {
      actionView.visibility = VISIBLE
      actionView.text = config.actionLabel
      actionView.setTextColor(config.colors.action)
      val wash = (config.colors.action and 0x00FFFFFF) or 0x19000000
      val mask = GradientDrawable().apply {
        cornerRadius = 6 * density
        setColor(Color.WHITE)
      }
      actionView.background = RippleDrawable(ColorStateList.valueOf(wash), null, mask)
    } else {
      actionView.visibility = GONE
    }

    closeView.visibility = if (config.closeButton) VISIBLE else GONE
    closeView.paint.color = (config.colors.icon and 0x00FFFFFF) or (0xB3 shl 24)
    val closeWash = (config.colors.icon and 0x00FFFFFF) or 0x19000000
    closeView.background = RippleDrawable(ColorStateList.valueOf(closeWash), null, null)

    requestLayout()
  }

  private fun styled(text: String, bold: List<IntRange>): CharSequence {
    if (bold.isEmpty()) return text
    val spannable = SpannableString(text)
    for (range in bold) {
      val end = range.last + 1
      if (range.first >= 0 && end <= text.length && range.first < end) {
        spannable.setSpan(StyleSpan(Typeface.BOLD), range.first, end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
      }
    }
    return spannable
  }

  // Layout, in px, worked out in onMeasure and placed in onLayout.
  private var titleTop = 0
  private var textStart = 0
  private var textWidth = 0

  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    val width = MeasureSpec.getSize(widthMeasureSpec)
    val config = config
    if (config == null) {
      setMeasuredDimension(width, dp(ToastMetrics.MIN_HEIGHT))
      return
    }

    var trailing = 0
    if (config.closeButton) {
      trailing += dp(ToastMetrics.CLOSE_SLOT_WIDTH)
    }
    if (config.actionLabel != null) {
      actionView.measure(
        MeasureSpec.makeMeasureSpec(width / 2, MeasureSpec.AT_MOST),
        MeasureSpec.makeMeasureSpec(0, MeasureSpec.UNSPECIFIED),
      )
      trailing += actionView.measuredWidth + dp(ToastMetrics.ACTION_MARGIN * 2 - ToastMetrics.ACTION_OVERLAP)
    }

    textStart = dp(
      when {
        config.icon != null -> ToastMetrics.TEXT_START_WITH_ICON
        config.isTwoLine -> ToastMetrics.TWO_LINE_TEXT_START
        else -> ToastMetrics.SINGLE_TEXT_START
      },
    )
    val end = dp(if (config.isTwoLine) ToastMetrics.TWO_LINE_TEXT_END else ToastMetrics.SINGLE_TEXT_END) + trailing
    textWidth = max(0, width - textStart - end)

    val textSpec = MeasureSpec.makeMeasureSpec(textWidth, MeasureSpec.EXACTLY)
    val free = MeasureSpec.makeMeasureSpec(0, MeasureSpec.UNSPECIFIED)
    titleView.measure(textSpec, free)
    var textHeight = titleView.measuredHeight
    if (config.isTwoLine) {
      descriptionView.measure(textSpec, free)
      textHeight += descriptionView.measuredHeight
    }

    val height = max(dp(ToastMetrics.MIN_HEIGHT), textHeight + dp(ToastMetrics.TEXT_VERTICAL_MARGIN * 2))
    titleTop = (height - textHeight) / 2

    iconView.measure(
      MeasureSpec.makeMeasureSpec(dp(ToastMetrics.ICON_SLOT_WIDTH), MeasureSpec.EXACTLY),
      MeasureSpec.makeMeasureSpec(dp(ToastMetrics.ICON_SLOT_HEIGHT), MeasureSpec.EXACTLY),
    )
    closeView.measure(
      MeasureSpec.makeMeasureSpec(dp(ToastMetrics.CLOSE_SLOT_WIDTH), MeasureSpec.EXACTLY),
      MeasureSpec.makeMeasureSpec(height, MeasureSpec.EXACTLY),
    )
    setMeasuredDimension(width, height)
  }

  override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
    val width = r - l
    val height = b - t
    val rtl = layoutDirection == LAYOUT_DIRECTION_RTL

    fun place(view: View, x: Int, y: Int) {
      val left = if (rtl) width - x - view.measuredWidth else x
      view.layout(left, y, left + view.measuredWidth, y + view.measuredHeight)
    }

    place(iconView, 0, (height - iconView.measuredHeight) / 2)
    place(titleView, textStart, titleTop)
    if (descriptionView.visibility != GONE) {
      place(descriptionView, textStart, titleTop + titleView.measuredHeight)
    }

    var trailingEdge = width
    if (closeView.visibility != GONE) {
      trailingEdge -= closeView.measuredWidth
      place(closeView, trailingEdge, 0)
    }
    if (actionView.visibility != GONE) {
      val x = trailingEdge - dp(ToastMetrics.ACTION_MARGIN) - actionView.measuredWidth
      place(actionView, x, (height - actionView.measuredHeight) / 2)
    }
  }

  /** Whether a point, in this view's space, lands on one of its buttons. */
  fun isOnButton(x: Float, y: Float): Boolean =
    listOf(actionView, closeView).any {
      it.visibility == VISIBLE && x >= it.left && x < it.right && y >= it.top && y < it.bottom
    }

  /** Measured height for [width], without laying out. */
  fun heightFor(width: Int): Int {
    measure(MeasureSpec.makeMeasureSpec(width, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(0, MeasureSpec.UNSPECIFIED))
    return measuredHeight
  }
}
