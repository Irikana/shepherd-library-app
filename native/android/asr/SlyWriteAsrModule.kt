package io.github.irikana.shepherdlibrary.asr

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.Build
import androidx.core.content.ContextCompat
import com.facebook.react.bridge.ActivityEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.bridge.WritableArray
import com.facebook.react.bridge.WritableMap
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.facebook.react.modules.core.PermissionAwareActivity
import com.facebook.react.modules.core.PermissionListener
import java.io.File
import java.util.concurrent.Executors
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.sqrt

class SlyWriteAsrModule(private val reactCtx: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactCtx),
    ActivityEventListener,
    PermissionListener {

    private val engineManager = AsrEngineManager()
    private val workerExecutor = Executors.newSingleThreadExecutor()
    private val ioExecutor = Executors.newCachedThreadPool()

    // Permission & picker pending promises
    private var pendingPermPromise: Promise? = null
    private var pendingPickerPromise: Promise? = null

    // Live dictation / long recording state
    private val liveRunning = AtomicBoolean(false)
    private val livePaused = AtomicBoolean(false)
    private val liveCanceled = AtomicBoolean(false)
    private var liveThread: Thread? = null
    private var liveFinalizeFuture: java.util.concurrent.Future<LiveResult>? = null

    // File transcription cancel flag
    private val fileCanceled = AtomicBoolean(false)

    init {
        reactCtx.addActivityEventListener(this)
    }

    override fun getName(): String = "SlyWriteAsr"

    override fun invalidate() {
        super.invalidate()
        liveCanceled.set(true)
        liveRunning.set(false)
        fileCanceled.set(true)
        engineManager.unload()
        workerExecutor.shutdownNow()
        ioExecutor.shutdownNow()
    }

    @ReactMethod
    fun addListener(eventName: String) {
        // Required for RN NativeEventEmitter
    }

    @ReactMethod
    fun removeListeners(count: Int) {
        // Required for RN NativeEventEmitter
    }

    @ReactMethod
    fun isAvailable(promise: Promise) {
        val sherpaOk = try {
            Class.forName("com.k2fsa.sherpa.onnx.OfflineRecognizer")
            true
        } catch (_: Throwable) {
            false
        }
        val map = Arguments.createMap()
        map.putBoolean("available", TinyAsrBridge.loaded || sherpaOk)
        map.putBoolean("tinyasr", TinyAsrBridge.loaded)
        map.putBoolean("sherpa", sherpaOk)
        map.putString("abi", Build.SUPPORTED_ABIS.firstOrNull() ?: "unknown")
        if (TinyAsrBridge.loaded) {
            map.putInt("tinyasrVersion", TinyAsrBridge.nativeVersion())
        }
        promise.resolve(map)
    }

    @ReactMethod
    fun requestRecordPermission(promise: Promise) {
        val granted = ContextCompat.checkSelfPermission(
            reactCtx,
            Manifest.permission.RECORD_AUDIO
        ) == PackageManager.PERMISSION_GRANTED
        if (granted) {
            promise.resolve(true)
            return
        }
        val activity = currentActivity as? PermissionAwareActivity
        if (activity == null) {
            promise.reject("NO_ACTIVITY", "无法请求麦克风权限：当前窗口不可用")
            return
        }
        pendingPermPromise = promise
        activity.requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), REQ_RECORD_AUDIO, this)
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<String>,
        grantResults: IntArray,
    ): Boolean {
        if (requestCode != REQ_RECORD_AUDIO) return false
        val p = pendingPermPromise
        pendingPermPromise = null
        val ok = grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED
        p?.resolve(ok)
        return true
    }

    @ReactMethod
    fun pickAudioFile(promise: Promise) {
        val activity = currentActivity
        if (activity == null) {
            promise.reject("NO_ACTIVITY", "无法打开文件选择器：当前窗口不可用")
            return
        }
        pendingPickerPromise?.resolve(null)
        pendingPickerPromise = promise
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "audio/*"
            putExtra(
                Intent.EXTRA_MIME_TYPES,
                arrayOf(
                    "audio/*",
                    "application/ogg",
                    "video/mp4",
                )
            )
        }
        try {
            activity.startActivityForResult(intent, REQ_PICK_AUDIO)
        } catch (e: Throwable) {
            pendingPickerPromise = null
            promise.reject("PICKER_ERR", e.message ?: "无法打开系统音频选择器", e)
        }
    }

    override fun onActivityResult(activity: Activity, requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode != REQ_PICK_AUDIO) return
        val promise = pendingPickerPromise
        pendingPickerPromise = null
        if (promise == null) return

        if (resultCode != Activity.RESULT_OK || data?.data == null) {
            promise.resolve(null)
            return
        }
        val uri = data.data!!
        try {
            reactCtx.contentResolver.takePersistableUriPermission(
                uri,
                Intent.FLAG_GRANT_READ_URI_PERMISSION
            )
        } catch (_: Throwable) {
            // Some providers do not support persistable permission; transient read still works
        }
        ioExecutor.execute {
            try {
                val meta = AudioDecoder.readAudioMeta(reactCtx, uri.toString())
                val map = Arguments.createMap().apply {
                    putString("uri", meta.uri)
                    putString("name", meta.name)
                    putDouble("sizeBytes", meta.sizeBytes.toDouble())
                    putDouble("durationSec", meta.durationSec)
                }
                promise.resolve(map)
            } catch (e: Throwable) {
                promise.reject("META_ERR", e.message ?: "读取音频文件信息失败", e)
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        // Not used
    }

    @ReactMethod
    fun gunzipFile(srcPath: String, dstPath: String, deleteSource: Boolean, promise: Promise) {
        ioExecutor.execute {
            try {
                AudioDecoder.gunzipFile(srcPath, dstPath, deleteSource)
                promise.resolve(true)
            } catch (e: Throwable) {
                promise.reject("GUNZIP_ERR", e.message ?: "模型解压失败", e)
            }
        }
    }

    @ReactMethod
    fun loadEngine(engineId: String, pathsMap: ReadableMap, promise: Promise) {
        val paths = readableMapToStrings(pathsMap)
        workerExecutor.execute {
            try {
                engineManager.ensureLoaded(engineId, paths)
                promise.resolve(true)
            } catch (e: Throwable) {
                promise.reject("LOAD_ERR", e.message ?: "加载语音引擎失败", e)
            }
        }
    }

    @ReactMethod
    fun unloadEngine(promise: Promise) {
        workerExecutor.execute {
            try {
                engineManager.unload()
                promise.resolve(true)
            } catch (e: Throwable) {
                promise.reject("UNLOAD_ERR", e.message ?: "释放语音引擎失败", e)
            }
        }
    }

    @SuppressLint("MissingPermission")
    @ReactMethod
    fun startLive(engineId: String, pathsMap: ReadableMap, options: ReadableMap, promise: Promise) {
        if (liveRunning.get()) {
            promise.reject("ALREADY_RUNNING", "已有正在进行的录音或口述任务")
            return
        }
        val granted = ContextCompat.checkSelfPermission(
            reactCtx,
            Manifest.permission.RECORD_AUDIO
        ) == PackageManager.PERMISSION_GRANTED
        if (!granted) {
            promise.reject("NO_PERMISSION", "未授予麦克风权限")
            return
        }

        val paths = readableMapToStrings(pathsMap)
        val mode = if (options.hasKey("mode")) options.getString("mode") ?: "dictation" else "dictation"
        val lang = if (options.hasKey("lang")) options.getString("lang") ?: "zh-Hans" else "zh-Hans"
        val saveWavPath = if (options.hasKey("saveWavPath")) options.getString("saveWavPath") else null

        liveRunning.set(true)
        livePaused.set(false)
        liveCanceled.set(false)

        val queue = LinkedBlockingQueue<FloatArray>(256)
        val sampleCounter = longArrayOf(0L)

        // Start inference / consumer worker
        liveFinalizeFuture = workerExecutor.submit<LiveResult> {
            runLiveConsumer(
                engineId = engineId,
                paths = paths,
                mode = mode,
                lang = lang,
                saveWavPath = saveWavPath,
                queue = queue,
                sampleCounter = sampleCounter,
            )
        }

        // Start AudioRecord producer thread
        val minBuf = AudioRecord.getMinBufferSize(
            AudioDecoder.TARGET_SAMPLE_RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT
        ).coerceAtLeast(3200)
        val recorder = AudioRecord(
            MediaRecorder.AudioSource.VOICE_RECOGNITION,
            AudioDecoder.TARGET_SAMPLE_RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT,
            minBuf * 2
        )
        if (recorder.state != AudioRecord.STATE_INITIALIZED) {
            liveRunning.set(false)
            liveCanceled.set(true)
            queue.offer(FloatArray(0))
            recorder.release()
            promise.reject("MIC_INIT_ERR", "麦克风初始化失败，请检查设备权限或是否被其他应用占用")
            return
        }

        val wavWriter = if (!saveWavPath.isNullOrBlank()) WavFileWriter(saveWavPath, 16000) else null

        liveThread = Thread({
            val shortBuf = ShortArray(1600) // 100ms at 16 kHz
            var lastLevelEmit = 0L
            try {
                recorder.startRecording()
                while (liveRunning.get() && !liveCanceled.get()) {
                    val n = recorder.read(shortBuf, 0, shortBuf.size)
                    if (n <= 0) continue
                    if (livePaused.get()) continue

                    wavWriter?.writePcm16(shortBuf, n)
                    sampleCounter[0] += n.toLong()

                    val floats = FloatArray(n)
                    var sumSq = 0.0
                    for (i in 0 until n) {
                        val v = shortBuf[i].toFloat() / 32768f
                        floats[i] = v
                        sumSq += (v * v).toDouble()
                    }

                    if (mode == "dictation") {
                        queue.offer(floats)
                    }

                    val now = System.currentTimeMillis()
                    if (now - lastLevelEmit >= 100L) {
                        lastLevelEmit = now
                        val rms = sqrt(sumSq / n).toFloat()
                        val normalized = (rms * 4.5f).coerceIn(0f, 1f)
                        emitEvent(Arguments.createMap().apply {
                            putString("type", "live_level")
                            putDouble("level", normalized.toDouble())
                            putDouble("durationSec", sampleCounter[0].toDouble() / 16000.0)
                        })
                    }
                }
            } catch (e: Throwable) {
                emitError(e.message ?: "录音采集异常")
            } finally {
                try {
                    recorder.stop()
                } catch (_: Throwable) {
                }
                try {
                    recorder.release()
                } catch (_: Throwable) {
                }
                try {
                    wavWriter?.close()
                } catch (_: Throwable) {
                }
                // Signal EOF to consumer
                queue.offer(FloatArray(0))
            }
        }, "SlyWrite-AudioRecord")
        liveThread?.start()
        promise.resolve(true)
    }

    @ReactMethod
    fun pauseLive(promise: Promise) {
        livePaused.set(true)
        emitLiveStatus("paused")
        promise.resolve(true)
    }

    @ReactMethod
    fun resumeLive(promise: Promise) {
        livePaused.set(false)
        emitLiveStatus("recording")
        promise.resolve(true)
    }

    @ReactMethod
    fun stopLive(promise: Promise) {
        liveRunning.set(false)
        val future = liveFinalizeFuture
        val recThread = liveThread
        ioExecutor.execute {
            try {
                recThread?.join(3000)
                val res = future?.get()
                liveFinalizeFuture = null
                liveThread = null
                emitLiveStatus("idle")
                if (res == null) {
                    promise.resolve(liveResultToMap(LiveResult("", emptyList(), 0.0, null)))
                } else {
                    promise.resolve(liveResultToMap(res))
                }
            } catch (e: Throwable) {
                liveFinalizeFuture = null
                liveThread = null
                emitLiveStatus("idle")
                val cause = e.cause ?: e
                promise.reject("STOP_LIVE_ERR", cause.message ?: "结束语音识别失败", cause)
            }
        }
    }

    @ReactMethod
    fun cancelLive(promise: Promise) {
        liveCanceled.set(true)
        liveRunning.set(false)
        val future = liveFinalizeFuture
        val recThread = liveThread
        ioExecutor.execute {
            try {
                recThread?.join(2000)
                try {
                    future?.get(2, TimeUnit.SECONDS)
                } catch (_: Throwable) {
                    future?.cancel(true)
                }
            } finally {
                liveFinalizeFuture = null
                liveThread = null
                emitLiveStatus("idle")
                promise.resolve(true)
            }
        }
    }

    @ReactMethod
    fun transcribeFile(
        engineId: String,
        pathsMap: ReadableMap,
        fileUri: String,
        options: ReadableMap,
        promise: Promise,
    ) {
        val paths = readableMapToStrings(pathsMap)
        val lang = if (options.hasKey("lang")) options.getString("lang") ?: "zh-Hans" else "zh-Hans"
        fileCanceled.set(false)

        workerExecutor.execute {
            try {
                emitFileProgress(0.02, "loading", null, null)
                engineManager.ensureLoaded(engineId, paths)
                if (fileCanceled.get()) {
                    promise.reject("CANCELED", "已取消转写")
                    return@execute
                }

                val result = when (engineId) {
                    AsrEngineManager.ENGINE_TINYASR -> transcribeFileTinyAsr(fileUri, lang)
                    AsrEngineManager.ENGINE_SENSEVOICE -> transcribeFileSenseVoice(fileUri)
                    else -> throw IllegalArgumentException("不支持的语音引擎：$engineId")
                }
                if (fileCanceled.get()) {
                    promise.reject("CANCELED", "已取消转写")
                    return@execute
                }
                emitFileProgress(1.0, "done", result.text, result.durationSec)
                promise.resolve(liveResultToMap(result))
            } catch (e: Throwable) {
                promise.reject("TRANSCRIBE_ERR", e.message ?: "音频转写失败", e)
            }
        }
    }

    @ReactMethod
    fun cancelTranscribe(promise: Promise) {
        fileCanceled.set(true)
        promise.resolve(true)
    }

    private fun runLiveConsumer(
        engineId: String,
        paths: Map<String, String>,
        mode: String,
        lang: String,
        saveWavPath: String?,
        queue: LinkedBlockingQueue<FloatArray>,
        sampleCounter: LongArray,
    ): LiveResult {
        if (mode == "long_record") {
            emitLiveStatus("recording", "正在录制音频…")
            while (true) {
                val chunk = queue.poll(200, TimeUnit.MILLISECONDS)
                if (chunk != null && chunk.isEmpty()) break
                if (!liveRunning.get() && queue.isEmpty()) break
            }
            val dur = sampleCounter[0].toDouble() / 16000.0
            val saved = saveWavPath?.let { AudioDecoder.stripFileScheme(it) }
            if (liveCanceled.get()) {
                if (saved != null) File(saved).delete()
                return LiveResult("", emptyList(), 0.0, null)
            }
            return LiveResult("", emptyList(), dur, saved)
        }

        // Dictation mode: load active engine & run live recognition
        emitLiveStatus("loading", "正在加载语音模型…")
        engineManager.ensureLoaded(engineId, paths)
        emitLiveStatus("recording", "正在识别…")

        return when (engineId) {
            AsrEngineManager.ENGINE_TINYASR -> runLiveTinyAsr(lang, queue, sampleCounter, saveWavPath)
            AsrEngineManager.ENGINE_SENSEVOICE -> runLiveSenseVoice(queue, sampleCounter, saveWavPath)
            else -> throw IllegalArgumentException("不支持的语音引擎：$engineId")
        }
    }

    private fun runLiveTinyAsr(
        lang: String,
        queue: LinkedBlockingQueue<FloatArray>,
        sampleCounter: LongArray,
        saveWavPath: String?,
    ): LiveResult {
        val modelsPtr = engineManager.getTinyModelsPtr()
        val sessionPtr = TinyAsrBridge.nativeSessionNew(modelsPtr, lang, 0, 0)
        val acc = TinyAsrTranscriptAccumulator()
        try {
            while (true) {
                val chunk = queue.poll(200, TimeUnit.MILLISECONDS) ?: continue
                if (chunk.isEmpty()) break
                if (liveCanceled.get()) return LiveResult("", emptyList(), 0.0, null)

                val json = TinyAsrBridge.decodeUtf8(
                    TinyAsrBridge.nativeSessionPush(sessionPtr, chunk, chunk.size)
                )
                if (acc.applySessionEvents(json)) {
                    emitLiveUpdate(acc.committedText(), acc.partialText(), acc.fullText(), sampleCounter[0] / 16000.0)
                }
            }
            if (liveCanceled.get()) return LiveResult("", emptyList(), 0.0, null)

            emitLiveStatus("finalizing", "正在精修标点与分段…")
            val finishJson = TinyAsrBridge.decodeUtf8(TinyAsrBridge.nativeSessionFinish(sessionPtr))
            acc.applySessionEvents(finishJson)
            val finalText = acc.fullText()
            val dur = sampleCounter[0].toDouble() / 16000.0
            emitLiveUpdate(finalText, "", finalText, dur)
            return LiveResult(
                text = finalText,
                paragraphs = acc.paragraphs(),
                durationSec = dur,
                wavPath = saveWavPath?.let { AudioDecoder.stripFileScheme(it) },
            )
        } finally {
            TinyAsrBridge.nativeSessionFree(sessionPtr)
        }
    }

    private fun runLiveSenseVoice(
        queue: LinkedBlockingQueue<FloatArray>,
        sampleCounter: LongArray,
        saveWavPath: String?,
    ): LiveResult {
        val vad = engineManager.createSherpaVad(minSilenceSec = 0.45f, maxSpeechSec = 15.0f)
        val sb = StringBuilder()
        var prevEndSample = -1L
        val vadBuf = FloatArray(512)
        var vadBufPos = 0

        fun drainVad() {
            while (!vad.empty()) {
                val seg = vad.front()
                vad.pop()
                if (seg.samples.size < 1600) continue
                val gapSec = if (prevEndSample >= 0) (seg.start - prevEndSample) / 16000.0 else 0.0
                prevEndSample = seg.start + seg.samples.size
                val piece = engineManager.decodeSenseVoiceSegment(seg.samples)
                if (piece.isNotEmpty()) {
                    AsrEngineManager.appendSegmentSmart(sb, piece, gapSec >= 2.0)
                    val full = sb.toString()
                    emitLiveUpdate(full, "", full, sampleCounter[0] / 16000.0)
                }
            }
        }

        try {
            while (true) {
                val chunk = queue.poll(200, TimeUnit.MILLISECONDS) ?: continue
                if (chunk.isEmpty()) break
                if (liveCanceled.get()) return LiveResult("", emptyList(), 0.0, null)

                var offset = 0
                while (offset < chunk.size) {
                    val take = minOf(512 - vadBufPos, chunk.size - offset)
                    System.arraycopy(chunk, offset, vadBuf, vadBufPos, take)
                    vadBufPos += take
                    offset += take
                    if (vadBufPos == 512) {
                        vad.acceptWaveform(vadBuf)
                        vadBufPos = 0
                    }
                }
                drainVad()
            }
            if (liveCanceled.get()) return LiveResult("", emptyList(), 0.0, null)

            emitLiveStatus("finalizing", "正在整理尾段语音…")
            if (vadBufPos > 0) {
                vad.acceptWaveform(vadBuf.copyOf(vadBufPos))
            }
            vad.flush()
            drainVad()
            val finalText = sb.toString().trim()
            val dur = sampleCounter[0].toDouble() / 16000.0
            emitLiveUpdate(finalText, "", finalText, dur)
            return LiveResult(
                text = finalText,
                paragraphs = TinyAsrTranscriptAccumulator.splitParagraphs(finalText),
                durationSec = dur,
                wavPath = saveWavPath?.let { AudioDecoder.stripFileScheme(it) },
            )
        } finally {
            vad.release()
        }
    }

    private fun transcribeFileTinyAsr(fileUri: String, lang: String): LiveResult {
        val modelsPtr = engineManager.getTinyModelsPtr()
        val filePtr = TinyAsrBridge.nativeFileNew(modelsPtr, lang, 0)
        val acc = TinyAsrTranscriptAccumulator()
        var lastEmit = 0L

        try {
            emitFileProgress(0.05, "decoding", null, null)
            val durationSec = AudioDecoder.decodeTo16kMono(reactCtx, fileUri) { samples, count, decodeProg ->
                if (fileCanceled.get()) return@decodeTo16kMono false
                TinyAsrBridge.nativeFilePush(filePtr, samples, count)
                while (!fileCanceled.get()) {
                    val nextJson = TinyAsrBridge.decodeUtf8(TinyAsrBridge.nativeFileNext(filePtr)) ?: break
                    acc.appendFileWords(nextJson)
                }
                val now = System.currentTimeMillis()
                if (now - lastEmit >= 200L) {
                    lastEmit = now
                    val p = (0.05 + decodeProg * 0.85).coerceIn(0.05, 0.90)
                    emitFileProgress(p, "transcribing", acc.fullText(), null)
                }
                !fileCanceled.get()
            }

            if (fileCanceled.get()) return LiveResult("", emptyList(), durationSec, null)

            TinyAsrBridge.nativeFileFinish(filePtr)
            while (!fileCanceled.get()) {
                val nextJson = TinyAsrBridge.decodeUtf8(TinyAsrBridge.nativeFileNext(filePtr)) ?: break
                acc.appendFileWords(nextJson)
                val fp = TinyAsrBridge.nativeFileProgress(filePtr)
                val p = if (fp >= 0f) (0.90 + fp * 0.09).coerceIn(0.90, 0.99) else 0.95
                emitFileProgress(p, "transcribing", acc.fullText(), durationSec)
            }

            val finalText = acc.fullText()
            return LiveResult(
                text = finalText,
                paragraphs = acc.paragraphs(),
                durationSec = durationSec,
                wavPath = null,
            )
        } finally {
            TinyAsrBridge.nativeFileFree(filePtr)
        }
    }

    private fun transcribeFileSenseVoice(fileUri: String): LiveResult {
        val vad = engineManager.createSherpaVad(minSilenceSec = 0.5f, maxSpeechSec = 20.0f)
        val sb = StringBuilder()
        var prevEndSample = -1L
        val vadBuf = FloatArray(512)
        var vadBufPos = 0
        var lastEmit = 0L

        fun drainVad(prog: Double) {
            while (!vad.empty() && !fileCanceled.get()) {
                val seg = vad.front()
                vad.pop()
                if (seg.samples.size < 1600) continue
                val gapSec = if (prevEndSample >= 0) (seg.start - prevEndSample) / 16000.0 else 0.0
                prevEndSample = seg.start + seg.samples.size
                val piece = engineManager.decodeSenseVoiceSegment(seg.samples)
                if (piece.isNotEmpty()) {
                    AsrEngineManager.appendSegmentSmart(sb, piece, gapSec >= 1.8)
                    emitFileProgress(prog, "transcribing", sb.toString(), null)
                }
            }
        }

        try {
            emitFileProgress(0.05, "decoding", null, null)
            val durationSec = AudioDecoder.decodeTo16kMono(reactCtx, fileUri) { samples, count, decodeProg ->
                if (fileCanceled.get()) return@decodeTo16kMono false
                var offset = 0
                while (offset < count) {
                    val take = minOf(512 - vadBufPos, count - offset)
                    System.arraycopy(samples, offset, vadBuf, vadBufPos, take)
                    vadBufPos += take
                    offset += take
                    if (vadBufPos == 512) {
                        vad.acceptWaveform(vadBuf)
                        vadBufPos = 0
                    }
                }
                val p = (0.05 + decodeProg * 0.88).coerceIn(0.05, 0.93)
                drainVad(p)
                val now = System.currentTimeMillis()
                if (now - lastEmit >= 250L) {
                    lastEmit = now
                    emitFileProgress(p, "transcribing", sb.toString(), null)
                }
                !fileCanceled.get()
            }

            if (fileCanceled.get()) return LiveResult("", emptyList(), durationSec, null)

            if (vadBufPos > 0) {
                vad.acceptWaveform(vadBuf.copyOf(vadBufPos))
            }
            vad.flush()
            drainVad(0.97)
            val finalText = sb.toString().trim()
            return LiveResult(
                text = finalText,
                paragraphs = TinyAsrTranscriptAccumulator.splitParagraphs(finalText),
                durationSec = durationSec,
                wavPath = null,
            )
        } finally {
            vad.release()
        }
    }

    private fun emitLiveUpdate(committed: String, partial: String, fullText: String, durationSec: Double) {
        emitEvent(Arguments.createMap().apply {
            putString("type", "live_update")
            putString("committed", committed)
            putString("partial", partial)
            putString("fullText", fullText)
            putDouble("durationSec", durationSec)
        })
    }

    private fun emitLiveStatus(status: String, message: String? = null) {
        emitEvent(Arguments.createMap().apply {
            putString("type", "live_status")
            putString("status", status)
            if (message != null) putString("message", message)
        })
    }

    private fun emitFileProgress(progress: Double, stage: String, partialText: String?, durationSec: Double?) {
        emitEvent(Arguments.createMap().apply {
            putString("type", "file_progress")
            putDouble("progress", progress)
            putString("stage", stage)
            if (partialText != null) putString("partialText", partialText)
            if (durationSec != null) putDouble("durationSec", durationSec)
        })
    }

    private fun emitError(message: String) {
        emitEvent(Arguments.createMap().apply {
            putString("type", "error")
            putString("message", message)
        })
    }

    private fun emitEvent(payload: WritableMap) {
        try {
            if (reactCtx.hasActiveReactInstance() || reactCtx.isBridgeless) {
                reactCtx
                    .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
                    .emit(EVENT_NAME, payload)
            }
        } catch (_: Throwable) {
        }
    }

    private fun liveResultToMap(res: LiveResult): WritableMap {
        val arr: WritableArray = Arguments.createArray()
        for (p in res.paragraphs) arr.pushString(p)
        return Arguments.createMap().apply {
            putString("text", res.text)
            putArray("paragraphs", arr)
            putDouble("durationSec", res.durationSec)
            if (res.wavPath != null) putString("wavPath", res.wavPath)
        }
    }

    private fun readableMapToStrings(map: ReadableMap): Map<String, String> {
        val out = HashMap<String, String>()
        val it = map.keySetIterator()
        while (it.hasNextKey()) {
            val k = it.nextKey()
            val v = map.getString(k)
            if (v != null) out[k] = v
        }
        return out
    }

    private data class LiveResult(
        val text: String,
        val paragraphs: List<String>,
        val durationSec: Double,
        val wavPath: String?,
    )

    companion object {
        private const val EVENT_NAME = "SlyWriteAsrEvent"
        private const val REQ_RECORD_AUDIO = 4201
        private const val REQ_PICK_AUDIO = 4202
    }
}
