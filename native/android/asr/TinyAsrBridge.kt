package io.github.irikana.shepherdlibrary.asr

import org.json.JSONArray
import org.json.JSONObject

/**
 * JNI wrapper for libtinyasr_jni.so (dkaraush/tinyasr) plus JSON word/event formatting helpers.
 */
object TinyAsrBridge {
    val loaded: Boolean = try {
        System.loadLibrary("tinyasr_jni")
        true
    } catch (_: Throwable) {
        false
    }

    @JvmStatic external fun nativeVersion(): Int
    @JvmStatic external fun nativeLoadFile(asrPath: String, vadPath: String, paraPath: String?): Long
    @JvmStatic external fun nativeFree(modelsPtr: Long)

    @JvmStatic external fun nativeSessionNew(modelsPtr: Long, lang: String, beam: Int, lowCpu: Int): Long
    @JvmStatic external fun nativeSessionPush(sessionPtr: Long, pcm: FloatArray, length: Int): ByteArray?
    @JvmStatic external fun nativeSessionFinish(sessionPtr: Long): ByteArray?
    @JvmStatic external fun nativeSessionFree(sessionPtr: Long)

    @JvmStatic external fun nativeFileNew(modelsPtr: Long, lang: String, beam: Int): Long
    @JvmStatic external fun nativeFilePush(filePtr: Long, pcm: FloatArray, length: Int)
    @JvmStatic external fun nativeFileFinish(filePtr: Long)
    @JvmStatic external fun nativeFileNext(filePtr: Long): ByteArray?
    @JvmStatic external fun nativeFileProgress(filePtr: Long): Float
    @JvmStatic external fun nativeFileFree(filePtr: Long)

    fun decodeUtf8(bytes: ByteArray?): String? {
        if (bytes == null || bytes.isEmpty()) return null
        return String(bytes, Charsets.UTF_8)
    }
}

data class TinyAsrWord(val text: String, val join: Boolean)

/**
 * Stateful accumulator for TinyASR live session events (`commit`, `replace`, `partial`)
 * and file transcription word arrays. Handles CJK/Latin spacing and paragraph breaks.
 */
class TinyAsrTranscriptAccumulator {
    private val committed = ArrayList<TinyAsrWord>()
    private var partialWords = ArrayList<TinyAsrWord>()

    fun applySessionEvents(jsonStr: String?): Boolean {
        if (jsonStr.isNullOrBlank()) return false
        var changed = false
        try {
            val arr = JSONArray(jsonStr)
            for (i in 0 until arr.length()) {
                val ev = arr.optJSONObject(i) ?: continue
                when (ev.optString("type")) {
                    "commit" -> {
                        val words = parseWordArray(ev.optJSONArray("words"))
                        if (words.isNotEmpty()) {
                            committed.addAll(words)
                            partialWords.clear()
                            changed = true
                        }
                    }
                    "replace" -> {
                        val words = parseWordArray(ev.optJSONArray("words"))
                        committed.clear()
                        committed.addAll(words)
                        partialWords.clear()
                        changed = true
                    }
                    "partial" -> {
                        val nextPartial = ArrayList<TinyAsrWord>()
                        nextPartial.addAll(parseWordArray(ev.optJSONArray("open")))
                        nextPartial.addAll(parseWordArray(ev.optJSONArray("tail")))
                        partialWords = nextPartial
                        changed = true
                    }
                }
            }
        } catch (_: Throwable) {
            // Ignore malformed chunk
        }
        return changed
    }

    fun appendFileWords(jsonStr: String?): Boolean {
        if (jsonStr.isNullOrBlank()) return false
        return try {
            val words = parseWordArray(JSONArray(jsonStr))
            if (words.isNotEmpty()) {
                committed.addAll(words)
                true
            } else {
                false
            }
        } catch (_: Throwable) {
            false
        }
    }

    fun committedText(): String = joinWords(committed)

    fun partialText(): String = joinWords(partialWords)

    fun fullText(): String {
        if (partialWords.isEmpty()) return committedText()
        val all = ArrayList<TinyAsrWord>(committed.size + partialWords.size)
        all.addAll(committed)
        all.addAll(partialWords)
        return joinWords(all)
    }

    fun paragraphs(): List<String> = splitParagraphs(fullText())

    companion object {
        private fun parseWordArray(arr: JSONArray?): List<TinyAsrWord> {
            if (arr == null || arr.length() == 0) return emptyList()
            val out = ArrayList<TinyAsrWord>(arr.length())
            for (i in 0 until arr.length()) {
                val obj: JSONObject = arr.optJSONObject(i) ?: continue
                val text = obj.optString("text", "")
                if (text.isEmpty()) continue
                val join = obj.optBoolean("join", false)
                out.add(TinyAsrWord(text, join))
            }
            return out
        }

        private fun isCjkOrFullwidth(ch: Char): Boolean {
            val code = ch.code
            return (code in 0x4E00..0x9FFF) ||
                (code in 0x3400..0x4DBF) ||
                (code in 0x3000..0x303F) ||
                (code in 0xFF00..0xFFEF) ||
                (code in 0x2000..0x206F)
        }

        private fun isOpeningPunct(ch: Char): Boolean {
            return ch == '(' || ch == '[' || ch == '{' || ch == '（' || ch == '「' || ch == '『' || ch == '《' || ch == '“'
        }

        private fun isClosingPunct(ch: Char): Boolean {
            return ch == ',' || ch == '.' || ch == '!' || ch == '?' || ch == ';' || ch == ':' ||
                ch == ')' || ch == ']' || ch == '}' || ch == '，' || ch == '。' || ch == '！' ||
                ch == '？' || ch == '、' || ch == '；' || ch == '：' || ch == '）' || ch == '」' ||
                ch == '』' || ch == '》' || ch == '”'
        }

        fun joinWords(words: List<TinyAsrWord>): String {
            if (words.isEmpty()) return ""
            val sb = StringBuilder(words.size * 4)
            for (w in words) {
                val t = w.text
                if (t.isEmpty()) continue
                if (t == "\n" || t == "\n\n") {
                    while (sb.isNotEmpty() && sb[sb.length - 1] == ' ') {
                        sb.deleteCharAt(sb.length - 1)
                    }
                    sb.append(t)
                    continue
                }
                if (sb.isNotEmpty()) {
                    val prev = sb[sb.length - 1]
                    val next = t[0]
                    val needSpace = !w.join &&
                        prev != '\n' &&
                        prev != ' ' &&
                        next != '\n' &&
                        !isOpeningPunct(prev) &&
                        !isClosingPunct(next) &&
                        !(isCjkOrFullwidth(prev) && isCjkOrFullwidth(next))
                    if (needSpace) {
                        sb.append(' ')
                    }
                }
                sb.append(t)
            }
            return sb.toString().trim()
        }

        fun splitParagraphs(text: String): List<String> {
            return text
                .replace("\r\n", "\n")
                .split(Regex("\n{2,}"))
                .map { it.trim() }
                .filter { it.isNotEmpty() }
        }
    }
}
