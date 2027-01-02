package io.github.irikana.shepherdlibrary.asr

import android.content.Context
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.provider.OpenableColumns
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.zip.GZIPInputStream
import kotlin.math.floor
import kotlin.math.min

data class AudioFileMeta(
    val uri: String,
    val name: String,
    val sizeBytes: Long,
    val durationSec: Double,
)

/**
 * Pure Android audio utilities:
 * - Native GZIP decompression for TinyASR model files (.tzf.gz / .onnx.gz / .tpar.gz)
 * - Streaming 16 kHz mono WAV recorder writer
 * - Universal audio decoder (MediaExtractor + MediaCodec, plus fast PCM WAV path)
 *   producing 16 kHz mono float32 PCM [-1, 1] without FFmpeg.
 */
object AudioDecoder {
    const val TARGET_SAMPLE_RATE = 16000

    fun gunzipFile(srcPath: String, dstPath: String, deleteSource: Boolean) {
        val src = File(stripFileScheme(srcPath))
        if (!src.exists()) {
            throw IllegalStateException("Compressed file not found: $srcPath")
        }
        val dst = File(stripFileScheme(dstPath))
        dst.parentFile?.mkdirs()
        val tmp = File(dst.parentFile, dst.name + ".part")
        if (tmp.exists()) tmp.delete()

        GZIPInputStream(BufferedInputStream(FileInputStream(src), 64 * 1024)).use { gis ->
            BufferedOutputStream(FileOutputStream(tmp), 64 * 1024).use { bos ->
                val buf = ByteArray(64 * 1024)
                while (true) {
                    val n = gis.read(buf)
                    if (n <= 0) break
                    bos.write(buf, 0, n)
                }
                bos.flush()
            }
        }
        if (dst.exists()) dst.delete()
        if (!tmp.renameTo(dst)) {
            throw IllegalStateException("Failed to finalize unpacked model file: ${dst.absolutePath}")
        }
        if (deleteSource) {
            src.delete()
        }
    }

    fun stripFileScheme(path: String): String {
        return if (path.startsWith("file://")) {
            Uri.parse(path).path ?: path.removePrefix("file://")
        } else {
            path
        }
    }

    fun readAudioMeta(context: Context, uriStr: String): AudioFileMeta {
        val uri = Uri.parse(uriStr)
        var name = "audio"
        var sizeBytes = 0L

        if (uri.scheme == "content") {
            context.contentResolver.query(uri, null, null, null, null)?.use { cursor ->
                if (cursor.moveToFirst()) {
                    val nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    if (nameIdx >= 0) {
                        name = cursor.getString(nameIdx) ?: name
                    }
                    val sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE)
                    if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) {
                        sizeBytes = cursor.getLong(sizeIdx)
                    }
                }
            }
        } else {
            val f = File(stripFileScheme(uriStr))
            name = f.name
            if (f.exists()) sizeBytes = f.length()
        }

        var durationSec = 0.0
        val mmr = MediaMetadataRetriever()
        try {
            if (uri.scheme == "content") {
                mmr.setDataSource(context, uri)
            } else {
                mmr.setDataSource(stripFileScheme(uriStr))
            }
            val durMs = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0L
            durationSec = durMs / 1000.0
        } catch (_: Throwable) {
            // Fallback: duration will be measured from decoded samples
        } finally {
            try {
                mmr.release()
            } catch (_: Throwable) {
            }
        }

        return AudioFileMeta(uri = uriStr, name = name, sizeBytes = sizeBytes, durationSec = durationSec)
    }

    /**
     * Decodes any Android-supported audio file (WAV/M4A/MP3/AAC/OGG/FLAC/OPUS/MP4) to 16 kHz mono float32 PCM.
     * Invokes [onChunk] with chunks of 16 kHz mono float samples and approximate decode progress [0..1].
     * Return false from [onChunk] to cancel early.
     * Returns total decoded duration in seconds.
     */
    fun decodeTo16kMono(
        context: Context,
        uriOrPath: String,
        onChunk: (samples: FloatArray, count: Int, decodeProgress: Float) -> Boolean,
    ): Double {
        // Fast path for plain local PCM WAV files
        if (!uriOrPath.startsWith("content://")) {
            val localFile = File(stripFileScheme(uriOrPath))
            if (localFile.exists() && isUncompressedPcmWav(localFile)) {
                return decodePcmWavFile(localFile, onChunk)
            }
        }

        val extractor = MediaExtractor()
        var codec: MediaCodec? = null
        try {
            if (uriOrPath.startsWith("content://")) {
                extractor.setDataSource(context, Uri.parse(uriOrPath), null)
            } else {
                extractor.setDataSource(stripFileScheme(uriOrPath))
            }

            var audioTrack = -1
            var trackFormat: MediaFormat? = null
            for (i in 0 until extractor.trackCount) {
                val fmt = extractor.getTrackFormat(i)
                val mime = fmt.getString(MediaFormat.KEY_MIME) ?: continue
                if (mime.startsWith("audio/")) {
                    audioTrack = i
                    trackFormat = fmt
                    break
                }
            }
            if (audioTrack < 0 || trackFormat == null) {
                throw IllegalArgumentException("未在所选文件中找到音频轨道")
            }

            extractor.selectTrack(audioTrack)
            val mime = trackFormat.getString(MediaFormat.KEY_MIME)
                ?: throw IllegalArgumentException("无法识别音频编码格式")
            val durationUs = if (trackFormat.containsKey(MediaFormat.KEY_DURATION)) {
                trackFormat.getLong(MediaFormat.KEY_DURATION)
            } else {
                0L
            }
            var sampleRate = if (trackFormat.containsKey(MediaFormat.KEY_SAMPLE_RATE)) {
                trackFormat.getInteger(MediaFormat.KEY_SAMPLE_RATE)
            } else {
                TARGET_SAMPLE_RATE
            }
            var channelCount = if (trackFormat.containsKey(MediaFormat.KEY_CHANNEL_COUNT)) {
                trackFormat.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
            } else {
                1
            }

            codec = MediaCodec.createDecoderByType(mime)
            codec.configure(trackFormat, null, null, 0)
            codec.start()

            val info = MediaCodec.BufferInfo()
            var inputDone = false
            var outputDone = false
            var totalOutputSamples = 0L
            var resampler = LinearResampler(sampleRate, TARGET_SAMPLE_RATE)

            while (!outputDone) {
                if (!inputDone) {
                    val inIdx = codec.dequeueInputBuffer(10_000)
                    if (inIdx >= 0) {
                        val inBuf = codec.getInputBuffer(inIdx)!!
                        val sampleSize = extractor.readSampleData(inBuf, 0)
                        if (sampleSize < 0) {
                            codec.queueInputBuffer(inIdx, 0, 0, 0L, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                            inputDone = true
                        } else {
                            val pts = extractor.sampleTime
                            codec.queueInputBuffer(inIdx, 0, sampleSize, pts, 0)
                            extractor.advance()
                        }
                    }
                }

                val outIdx = codec.dequeueOutputBuffer(info, 10_000)
                when {
                    outIdx >= 0 -> {
                        val outBuf = codec.getOutputBuffer(outIdx)
                        var keepGoing = true
                        if (outBuf != null && info.size > 0) {
                            outBuf.position(info.offset)
                            outBuf.limit(info.offset + info.size)
                            val mono = pcm16BufferToMonoFloat(outBuf, info.size, channelCount)
                            val resampled = resampler.process(mono)
                            if (resampled.isNotEmpty()) {
                                totalOutputSamples += resampled.size
                                val progress = if (durationUs > 0L) {
                                    (info.presentationTimeUs.toFloat() / durationUs.toFloat()).coerceIn(0f, 1f)
                                } else {
                                    0f
                                }
                                keepGoing = onChunk(resampled, resampled.size, progress)
                            }
                        }
                        codec.releaseOutputBuffer(outIdx, false)
                        if (!keepGoing) {
                            return totalOutputSamples.toDouble() / TARGET_SAMPLE_RATE
                        }
                        if ((info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) {
                            outputDone = true
                        }
                    }
                    outIdx == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> {
                        val fmt = codec.outputFormat
                        if (fmt.containsKey(MediaFormat.KEY_SAMPLE_RATE)) {
                            val newSr = fmt.getInteger(MediaFormat.KEY_SAMPLE_RATE)
                            if (newSr != sampleRate && newSr > 0) {
                                sampleRate = newSr
                                resampler = LinearResampler(sampleRate, TARGET_SAMPLE_RATE)
                            }
                        }
                        if (fmt.containsKey(MediaFormat.KEY_CHANNEL_COUNT)) {
                            channelCount = fmt.getInteger(MediaFormat.KEY_CHANNEL_COUNT).coerceAtLeast(1)
                        }
                    }
                }
            }
            return totalOutputSamples.toDouble() / TARGET_SAMPLE_RATE
        } finally {
            try {
                codec?.stop()
            } catch (_: Throwable) {
            }
            try {
                codec?.release()
            } catch (_: Throwable) {
            }
            try {
                extractor.release()
            } catch (_: Throwable) {
            }
        }
    }

    private fun pcm16BufferToMonoFloat(buf: ByteBuffer, byteSize: Int, channels: Int): FloatArray {
        val totalShorts = byteSize / 2
        if (totalShorts <= 0) return FloatArray(0)
        val ch = channels.coerceAtLeast(1)
        val frames = totalShorts / ch
        val out = FloatArray(frames)
        val dup = buf.slice().order(ByteOrder.LITTLE_ENDIAN)
        if (ch == 1) {
            for (i in 0 until frames) {
                out[i] = dup.short.toFloat() / 32768f
            }
        } else {
            val inv = 1f / (32768f * ch)
            for (i in 0 until frames) {
                var sum = 0f
                for (c in 0 until ch) {
                    sum += dup.short.toFloat()
                }
                out[i] = sum * inv
            }
        }
        return out
    }

    private fun isUncompressedPcmWav(file: File): Boolean {
        if (file.length() < 44) return false
        return try {
            FileInputStream(file).use { fis ->
                val hdr = ByteArray(12)
                if (fis.read(hdr) != 12) return false
                hdr[0] == 'R'.code.toByte() && hdr[1] == 'I'.code.toByte() &&
                    hdr[2] == 'F'.code.toByte() && hdr[3] == 'F'.code.toByte() &&
                    hdr[8] == 'W'.code.toByte() && hdr[9] == 'A'.code.toByte() &&
                    hdr[10] == 'V'.code.toByte() && hdr[11] == 'E'.code.toByte()
            }
        } catch (_: Throwable) {
            false
        }
    }

    private fun decodePcmWavFile(
        file: File,
        onChunk: (samples: FloatArray, count: Int, decodeProgress: Float) -> Boolean,
    ): Double {
        BufferedInputStream(FileInputStream(file), 64 * 1024).use { bis ->
            val riff = ByteArray(12)
            if (bis.read(riff) != 12) throw IllegalArgumentException("无效 WAV 文件头")

            var audioFormat = 1
            var channels = 1
            var sampleRate = TARGET_SAMPLE_RATE
            var bitsPerSample = 16
            var dataSize = 0L

            val chunkHdr = ByteArray(8)
            while (bis.read(chunkHdr) == 8) {
                val id = String(chunkHdr, 0, 4, Charsets.US_ASCII)
                val size = ByteBuffer.wrap(chunkHdr, 4, 4).order(ByteOrder.LITTLE_ENDIAN).int.toLong() and 0xFFFFFFFFL
                if (id == "fmt ") {
                    val fmtBytes = ByteArray(size.toInt().coerceAtMost(256))
                    var read = 0
                    while (read < fmtBytes.size) {
                        val n = bis.read(fmtBytes, read, fmtBytes.size - read)
                        if (n <= 0) break
                        read += n
                    }
                    if (size > fmtBytes.size) {
                        skipFully(bis, size - fmtBytes.size)
                    }
                    val bb = ByteBuffer.wrap(fmtBytes).order(ByteOrder.LITTLE_ENDIAN)
                    audioFormat = bb.short.toInt() and 0xFFFF
                    channels = (bb.short.toInt() and 0xFFFF).coerceAtLeast(1)
                    sampleRate = bb.int
                    bb.int // byteRate
                    bb.short // blockAlign
                    bitsPerSample = bb.short.toInt() and 0xFFFF
                } else if (id == "data") {
                    dataSize = size
                    break
                } else {
                    skipFully(bis, size + (size and 1L))
                }
            }

            if (audioFormat != 1 || bitsPerSample != 16 || dataSize <= 0L) {
                // Non-16-bit PCM WAV: fall back to MediaCodec
                return decodeWithMediaCodecFallback(file, onChunk)
            }

            val resampler = LinearResampler(sampleRate, TARGET_SAMPLE_RATE)
            val blockAlign = channels * 2
            val readBufSize = (32768 / blockAlign).coerceAtLeast(1) * blockAlign
            val rawBuf = ByteArray(readBufSize)
            var bytesReadTotal = 0L
            var totalOut = 0L

            while (bytesReadTotal < dataSize) {
                val toRead = min(rawBuf.size.toLong(), dataSize - bytesReadTotal).toInt()
                val n = bis.read(rawBuf, 0, toRead)
                if (n <= 0) break
                bytesReadTotal += n
                val aligned = (n / blockAlign) * blockAlign
                if (aligned <= 0) continue
                val mono = pcm16BufferToMonoFloat(ByteBuffer.wrap(rawBuf, 0, aligned), aligned, channels)
                val out = resampler.process(mono)
                if (out.isNotEmpty()) {
                    totalOut += out.size
                    val prog = (bytesReadTotal.toFloat() / dataSize.toFloat()).coerceIn(0f, 1f)
                    if (!onChunk(out, out.size, prog)) {
                        return totalOut.toDouble() / TARGET_SAMPLE_RATE
                    }
                }
            }
            return totalOut.toDouble() / TARGET_SAMPLE_RATE
        }
    }

    private fun decodeWithMediaCodecFallback(
        file: File,
        onChunk: (samples: FloatArray, count: Int, decodeProgress: Float) -> Boolean,
    ): Double {
        // Re-enter MediaCodec by using a synthetic wrapper
        val extractor = MediaExtractor()
        var codec: MediaCodec? = null
        try {
            extractor.setDataSource(file.absolutePath)
            var audioTrack = -1
            var trackFormat: MediaFormat? = null
            for (i in 0 until extractor.trackCount) {
                val fmt = extractor.getTrackFormat(i)
                if ((fmt.getString(MediaFormat.KEY_MIME) ?: "").startsWith("audio/")) {
                    audioTrack = i
                    trackFormat = fmt
                    break
                }
            }
            if (audioTrack < 0 || trackFormat == null) throw IllegalArgumentException("无法解码该 WAV 文件")
            extractor.selectTrack(audioTrack)
            val mime = trackFormat.getString(MediaFormat.KEY_MIME)!!
            var sr = if (trackFormat.containsKey(MediaFormat.KEY_SAMPLE_RATE)) trackFormat.getInteger(MediaFormat.KEY_SAMPLE_RATE) else TARGET_SAMPLE_RATE
            var ch = if (trackFormat.containsKey(MediaFormat.KEY_CHANNEL_COUNT)) trackFormat.getInteger(MediaFormat.KEY_CHANNEL_COUNT) else 1
            val durUs = if (trackFormat.containsKey(MediaFormat.KEY_DURATION)) trackFormat.getLong(MediaFormat.KEY_DURATION) else 0L
            codec = MediaCodec.createDecoderByType(mime)
            codec.configure(trackFormat, null, null, 0)
            codec.start()
            val info = MediaCodec.BufferInfo()
            var inDone = false
            var outDone = false
            var totalOut = 0L
            var resampler = LinearResampler(sr, TARGET_SAMPLE_RATE)
            while (!outDone) {
                if (!inDone) {
                    val idx = codec.dequeueInputBuffer(10_000)
                    if (idx >= 0) {
                        val b = codec.getInputBuffer(idx)!!
                        val sz = extractor.readSampleData(b, 0)
                        if (sz < 0) {
                            codec.queueInputBuffer(idx, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                            inDone = true
                        } else {
                            codec.queueInputBuffer(idx, 0, sz, extractor.sampleTime, 0)
                            extractor.advance()
                        }
                    }
                }
                val idx = codec.dequeueOutputBuffer(info, 10_000)
                if (idx >= 0) {
                    val b = codec.getOutputBuffer(idx)
                    var cont = true
                    if (b != null && info.size > 0) {
                        b.position(info.offset)
                        b.limit(info.offset + info.size)
                        val mono = pcm16BufferToMonoFloat(b, info.size, ch)
                        val res = resampler.process(mono)
                        if (res.isNotEmpty()) {
                            totalOut += res.size
                            val p = if (durUs > 0) (info.presentationTimeUs.toFloat() / durUs).coerceIn(0f, 1f) else 0f
                            cont = onChunk(res, res.size, p)
                        }
                    }
                    codec.releaseOutputBuffer(idx, false)
                    if (!cont) return totalOut.toDouble() / TARGET_SAMPLE_RATE
                    if ((info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) outDone = true
                } else if (idx == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                    val fmt = codec.outputFormat
                    if (fmt.containsKey(MediaFormat.KEY_SAMPLE_RATE)) {
                        val nsr = fmt.getInteger(MediaFormat.KEY_SAMPLE_RATE)
                        if (nsr > 0 && nsr != sr) {
                            sr = nsr
                            resampler = LinearResampler(sr, TARGET_SAMPLE_RATE)
                        }
                    }
                    if (fmt.containsKey(MediaFormat.KEY_CHANNEL_COUNT)) {
                        ch = fmt.getInteger(MediaFormat.KEY_CHANNEL_COUNT).coerceAtLeast(1)
                    }
                }
            }
            return totalOut.toDouble() / TARGET_SAMPLE_RATE
        } finally {
            try { codec?.stop() } catch (_: Throwable) {}
            try { codec?.release() } catch (_: Throwable) {}
            try { extractor.release() } catch (_: Throwable) {}
        }
    }

    private fun skipFully(bis: BufferedInputStream, bytes: Long) {
        var remaining = bytes
        while (remaining > 0) {
            val skipped = bis.skip(remaining)
            if (skipped <= 0) {
                if (bis.read() < 0) break
                remaining -= 1
            } else {
                remaining -= skipped
            }
        }
    }
}

/** Stateful streaming linear resampler preserving fractional phase across chunks. */
class LinearResampler(private val inRate: Int, private val outRate: Int) {
    private var fracPos = 0.0
    private var prevSample = 0f
    private var hasPrev = false

    fun process(input: FloatArray): FloatArray {
        if (input.isEmpty() || inRate <= 0 || inRate == outRate) return input
        val step = inRate.toDouble() / outRate.toDouble()
        val estOut = ((input.size + 2) / step).toInt().coerceAtLeast(1)
        val out = FloatArray(estOut)
        var outCount = 0
        var pos = fracPos
        while (pos < input.size.toDouble()) {
            val i0 = floor(pos).toInt()
            val frac = (pos - i0).toFloat()
            val s0 = if (i0 < 0) (if (hasPrev) prevSample else input[0]) else input[i0]
            val s1 = if (i0 + 1 < input.size) input[i0 + 1] else input[input.size - 1]
            if (outCount >= out.size) break
            out[outCount++] = s0 + (s1 - s0) * frac
            pos += step
        }
        fracPos = pos - input.size.toDouble()
        prevSample = input[input.size - 1]
        hasPrev = true
        return if (outCount == out.size) out else out.copyOf(outCount)
    }
}

/** Streaming 16 kHz mono 16-bit PCM WAV writer for long recordings. */
class WavFileWriter(path: String, private val sampleRate: Int = 16000) {
    private val file = File(AudioDecoder.stripFileScheme(path))
    private val raf: RandomAccessFile
    private var dataBytes = 0L

    init {
        file.parentFile?.mkdirs()
        if (file.exists()) file.delete()
        raf = RandomAccessFile(file, "rw")
        raf.write(ByteArray(44))
    }

    fun writePcm16(samples: ShortArray, count: Int) {
        if (count <= 0) return
        val bytes = ByteArray(count * 2)
        val bb = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
        for (i in 0 until count) {
            bb.putShort(samples[i])
        }
        raf.write(bytes)
        dataBytes += bytes.size
    }

    fun close(): String {
        val header = ByteBuffer.allocate(44).order(ByteOrder.LITTLE_ENDIAN)
        header.put("RIFF".toByteArray(Charsets.US_ASCII))
        header.putInt((36L + dataBytes).toInt())
        header.put("WAVE".toByteArray(Charsets.US_ASCII))
        header.put("fmt ".toByteArray(Charsets.US_ASCII))
        header.putInt(16) // PCM fmt chunk size
        header.putShort(1) // PCM format
        header.putShort(1) // mono
        header.putInt(sampleRate)
        header.putInt(sampleRate * 2) // byte rate
        header.putShort(2) // block align
        header.putShort(16) // bits per sample
        header.put("data".toByteArray(Charsets.US_ASCII))
        header.putInt(dataBytes.toInt())
        raf.seek(0)
        raf.write(header.array())
        raf.close()
        return file.absolutePath
    }
}
