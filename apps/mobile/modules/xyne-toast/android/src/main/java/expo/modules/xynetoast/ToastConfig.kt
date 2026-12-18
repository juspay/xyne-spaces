package expo.modules.xynetoast

/** One toast as JavaScript described it, already resolved: no defaults are left to apply. */
data class ToastConfig(
  val id: String,
  val title: String?,
  val description: String?,
  /** Ranges of [description] to set in bold, as `[start, end)` UTF-16 offsets. */
  val descriptionBold: List<IntRange>,
  val icon: Icon?,
  val iconAnimated: Boolean,
  val actionLabel: String?,
  val actionDismisses: Boolean,
  val closeButton: Boolean,
  /** Milliseconds on screen once settled; negative stays until dismissed. */
  val duration: Long,
  val swipeToDismiss: Boolean,
  val pressable: Boolean,
  val dismissOnPress: Boolean,
  val position: Position,
  /** Distance from the screen edge in dp, past the system bars; `null` takes the app-wide inset. */
  val offset: Float?,
  val avoidKeyboard: Boolean,
  val colors: Colors,
  val titleLines: Int,
  val descriptionLines: Int,
  val announcement: String,
) {
  enum class Position { TOP, BOTTOM }

  sealed class Icon {
    data class Vector(val paths: List<String>, val viewBox: Float, val fill: Boolean, val strokeWidth: Float) : Icon()
    object Spinner : Icon()
    data class Image(val uri: String, val tint: Boolean, val circle: Boolean) : Icon()
  }

  data class Colors(
    val background: Int,
    val title: Int,
    val description: Int,
    val action: Int,
    val icon: Int,
  )

  /** Whether the layout is the two-line one: a bold title over a description. */
  val isTwoLine: Boolean get() = title != null && description != null

  companion object {
    private const val WHITE = 0xFFFFFFFF.toInt()

    fun from(payload: Map<String, Any?>): ToastConfig? {
      val id = payload["id"] as? String ?: return null
      val title = text(payload["title"])
      val description = text(payload["description"])
      if (title == null && description == null) return null

      val flat = (payload["descriptionBold"] as? List<*>)?.mapNotNull { (it as? Number)?.toInt() } ?: emptyList()
      val bold = (0 until flat.size - 1 step 2).map { flat[it] until flat[it + 1] }

      @Suppress("UNCHECKED_CAST")
      val colors = payload["colors"] as? Map<String, Any?> ?: emptyMap()

      return ToastConfig(
        id = id,
        title = title,
        description = description,
        descriptionBold = bold,
        icon = icon(payload["icon"]),
        iconAnimated = payload["iconAnimated"] as? Boolean ?: true,
        actionLabel = text(payload["actionLabel"]),
        actionDismisses = payload["actionDismisses"] as? Boolean ?: true,
        closeButton = payload["closeButton"] as? Boolean ?: false,
        duration = (payload["duration"] as? Number)?.toLong() ?: 2750L,
        swipeToDismiss = payload["swipeToDismiss"] as? Boolean ?: true,
        pressable = payload["pressable"] as? Boolean ?: false,
        dismissOnPress = payload["dismissOnPress"] as? Boolean ?: false,
        position = if (payload["position"] == "top") Position.TOP else Position.BOTTOM,
        offset = (payload["offset"] as? Number)?.toFloat(),
        avoidKeyboard = payload["avoidKeyboard"] as? Boolean ?: true,
        colors = Colors(
          background = color(colors["background"]) ?: 0xF5181818.toInt(),
          title = color(colors["title"]) ?: WHITE,
          description = color(colors["description"]) ?: WHITE,
          action = color(colors["action"]) ?: 0xFF6CB7FF.toInt(),
          icon = color(colors["icon"]) ?: WHITE,
        ),
        titleLines = (payload["titleLines"] as? Number)?.toInt() ?: 2,
        descriptionLines = (payload["descriptionLines"] as? Number)?.toInt() ?: 3,
        announcement = payload["announcement"] as? String ?: listOfNotNull(title, description).joinToString(". "),
      )
    }

    private fun text(value: Any?): String? = (value as? String)?.takeIf { it.isNotEmpty() }

    /** `processColor` hands over an ARGB integer, as a double across the bridge. */
    private fun color(value: Any?): Int? = (value as? Number)?.toLong()?.toInt()

    private fun icon(value: Any?): Icon? {
      val payload = value as? Map<*, *> ?: return null
      return when (payload["kind"]) {
        "vector" -> {
          val paths = (payload["paths"] as? List<*>)?.filterIsInstance<String>()?.takeIf { it.isNotEmpty() } ?: return null
          Icon.Vector(
            paths = paths,
            viewBox = (payload["viewBox"] as? Number)?.toFloat() ?: 24f,
            fill = payload["style"] == "fill",
            strokeWidth = (payload["strokeWidth"] as? Number)?.toFloat() ?: 2f,
          )
        }
        "spinner" -> Icon.Spinner
        "image" -> {
          val uri = payload["uri"] as? String ?: return null
          Icon.Image(uri, payload["tint"] as? Boolean ?: false, payload["shape"] == "circle")
        }
        else -> null
      }
    }
  }
}
