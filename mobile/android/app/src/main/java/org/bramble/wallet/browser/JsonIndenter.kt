package org.bramble.wallet.browser

/**
 * [json] re-indented one value per line: it is never parsed, so no number or key order can change
 * between what is shown and what is signed (as iOS `indented`). String contents are copied verbatim;
 * only whitespace outside strings moves.
 */
internal fun indentedJson(json: String): String = JsonIndenter().apply { json.forEach(::take) }.text

/** [indentedJson]'s walk: string text is copied as is; outside it, only structure moves. */
private class JsonIndenter {
    private val out = StringBuilder()
    private var depth = 0
    private var inString = false
    private var escaped = false

    val text: String get() = out.toString()

    fun take(char: Char) = if (inString) inside(char) else outside(char)

    private fun inside(char: Char) {
        out.append(char)
        when {
            escaped -> escaped = false
            char == '\\' -> escaped = true
            char == '"' -> inString = false
        }
    }

    private fun outside(char: Char) {
        when (char) {
            '"' -> {
                inString = true
                out.append(char)
            }

            '{', '[' -> {
                depth += 1
                out.append(char)
                newline()
            }

            '}', ']' -> {
                depth -= 1
                newline()
                out.append(char)
            }

            ',' -> {
                out.append(char)
                newline()
            }

            ':' -> {
                out.append(": ")
            }

            else -> {
                if (!char.isWhitespace()) out.append(char)
            }
        }
    }

    private fun newline() {
        out.append('\n').append("  ".repeat(depth))
    }
}
