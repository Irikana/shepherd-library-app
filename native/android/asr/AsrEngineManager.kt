package io.github.irikana.shepherdlibrary.asr

import com.k2fsa.sherpa.onnx.FeatureConfig
import com.k2fsa.sherpa.onnx.OfflineModelConfig
import com.k2fsa.sherpa.onnx.OfflineRecognizer
import com.k2fsa.sherpa.onnx.OfflineRecognizerConfig
import com.k2fsa.sherpa.onnx.OfflineSenseVoiceModelConfig
import com.k2fsa.sherpa.onnx.SileroVadModelConfig
import com.k2fsa.sherpa.onnx.Vad
import com.k2fsa.sherpa.onnx.VadModelConfig
import java.io.File

/**
 * Manages the active native ASR engine in RAM.
 * Strictly guarantees at most ONE engine is loaded at a time so TinyASR and SenseVoice never stack RAM.
 */
class AsrEngineManager {
    private val lock = Any()

    private var activeKey: String? = null
    private var activeEngineId: String? = null

    // Engine A: TinyASR
    private var tinyModelsPtr: Long = 0L

    // Engine B: Sherpa-ONNX (SenseVoice-Small INT8 + Silero VAD)
    private var sherpaRecognizer: OfflineRecognizer? = null
    private var sherpaVadModelPath: String? = null

    fun ensureLoaded(engineId: String, paths: Map<String, String>) {
        val key = buildKey(engineId, paths)
        synchronized(lock) {
            if (activeKey == key && isCurrentlyLoadedLocked(engineId)) {
                return
            }
            unloadLocked()

            when (engineId) {
                ENGINE_TINYASR -> loadTinyAsrLocked(paths)
                ENGINE_SENSEVOICE -> loadSenseVoiceLocked(paths)
                else -> throw IllegalArgumentException("不支持的语音引擎：$engineId")
            }
            activeEngineId = engineId
            activeKey = key
        }
    }

    fun unload() {
        synchronized(lock) {
            unloadLocked()
        }
    }

    fun getTinyModelsPtr(): Long = synchronized(lock) { tinyModelsPtr }

    fun getSherpaRecognizer(): OfflineRecognizer? = synchronized(lock) { sherpaRecognizer }

    fun createSherpaVad(minSilenceSec: Float = 0.45f, maxSpeechSec: Float = 15.0f): Vad {
        val vadPath = synchronized(lock) { sherpaVadModelPath }
            ?: throw IllegalStateException("Silero VAD 模型路径未加载")
        val cfg = VadModelConfig(
            sileroVadModelConfig = SileroVadModelConfig(
                model = vadPath,
                threshold = 0.5f,
                minSilenceDuration = minSilenceSec,
                minSpeechDuration = 0.25f,
                windowSize = 512,
                maxSpeechDuration = maxSpeechSec,
            ),
            sampleRate = 16000,
            numThreads = 1,
            provider = "cpu",
            debug = false,
        )
        return Vad(assetManager = null, config = cfg)
    }

    fun decodeSenseVoiceSegment(samples: FloatArray): String {
        if (samples.isEmpty()) return ""
        val recognizer = synchronized(lock) { sherpaRecognizer }
            ?: throw IllegalStateException("SenseVoice 引擎尚未加载")
        val stream = recognizer.createStream()
        return try {
            stream.acceptWaveform(samples, 16000)
            recognizer.decode(stream)
            val raw = recognizer.getResult(stream).text
            cleanSenseVoiceText(raw)
        } finally {
            stream.release()
        }
    }

    private fun isCurrentlyLoadedLocked(engineId: String): Boolean {
        return when (engineId) {
            ENGINE_TINYASR -> tinyModelsPtr != 0L
            ENGINE_SENSEVOICE -> sherpaRecognizer != null
            else -> false
        }
    }

    private fun unloadLocked() {
        if (tinyModelsPtr != 0L) {
            try {
                TinyAsrBridge.nativeFree(tinyModelsPtr)
            } catch (_: Throwable) {
            }
            tinyModelsPtr = 0L
        }
        sherpaRecognizer?.let {
            try {
                it.release()
            } catch (_: Throwable) {
            }
        }
        sherpaRecognizer = null
        sherpaVadModelPath = null
        activeEngineId = null
        activeKey = null
    }

    private fun loadTinyAsrLocked(paths: Map<String, String>) {
        if (!TinyAsrBridge.loaded) {
            throw IllegalStateException("当前安装包未包含 TinyASR 原生库（请使用 arm64-v8a 正式安装包）")
        }
        val asrPath = AudioDecoder.stripFileScheme(paths["asr"] ?: "")
        val vadPath = AudioDecoder.stripFileScheme(paths["vad"] ?: "")
        val paraPath = paths["para"]?.takeIf { it.isNotBlank() }?.let { AudioDecoder.stripFileScheme(it) }

        if (!File(asrPath).exists()) throw IllegalStateException("缺少 TinyASR 主模型文件：$asrPath")
        if (!File(vadPath).exists()) throw IllegalStateException("缺少 Silero VAD 文件：$vadPath")
        val validPara = if (paraPath != null && File(paraPath).exists()) paraPath else null

        tinyModelsPtr = TinyAsrBridge.nativeLoadFile(asrPath, vadPath, validPara)
    }

    private fun loadSenseVoiceLocked(paths: Map<String, String>) {
        val modelPath = AudioDecoder.stripFileScheme(paths["model"] ?: "")
        val tokensPath = AudioDecoder.stripFileScheme(paths["tokens"] ?: "")
        val vadPath = AudioDecoder.stripFileScheme(paths["vad"] ?: "")

        if (!File(modelPath).exists()) throw IllegalStateException("缺少 SenseVoice 模型文件：$modelPath")
        if (!File(tokensPath).exists()) throw IllegalStateException("缺少 SenseVoice 词表文件：$tokensPath")
        if (!File(vadPath).exists()) throw IllegalStateException("缺少 Silero VAD 文件：$vadPath")

        val threads = Runtime.getRuntime().availableProcessors().coerceIn(2, 4)
        val config = OfflineRecognizerConfig(
            featConfig = FeatureConfig(sampleRate = 16000, featureDim = 80),
            modelConfig = OfflineModelConfig(
                senseVoice = OfflineSenseVoiceModelConfig(
                    model = modelPath,
                    language = "auto",
                    useInverseTextNormalization = true,
                ),
                tokens = tokensPath,
                numThreads = threads,
                provider = "cpu",
                debug = false,
            ),
            decodingMethod = "greedy_search",
        )
        sherpaRecognizer = OfflineRecognizer(assetManager = null, config = config)
        sherpaVadModelPath = vadPath
    }

    private fun buildKey(engineId: String, paths: Map<String, String>): String {
        val sorted = paths.entries.sortedBy { it.key }.joinToString("|") { "${it.key}=${it.value}" }
        return "$engineId::$sorted"
    }

    companion object {
        const val ENGINE_TINYASR = "tinyasr-zh"
        const val ENGINE_SENSEVOICE = "sensevoice-int8"

        private val SPECIAL_TAG_REGEX = Regex("<\\|[^|]+\\|>")

        fun cleanSenseVoiceText(raw: String): String {
            return raw.replace(SPECIAL_TAG_REGEX, "").trim()
        }

        fun appendSegmentSmart(sb: StringBuilder, piece: String, paragraphBreak: Boolean) {
            val clean = piece.trim()
            if (clean.isEmpty()) return
            if (sb.isEmpty()) {
                sb.append(clean)
                return
            }
            if (paragraphBreak) {
                sb.append("\n\n").append(clean)
                return
            }
            val prev = sb[sb.length - 1]
            val next = clean[0]
            val prevAscii = prev.code in 0x30..0x7A
            val nextAscii = next.code in 0x30..0x7A
            if (prevAscii && nextAscii) {
                sb.append(' ')
            }
            sb.append(clean)
        }
    }
}
