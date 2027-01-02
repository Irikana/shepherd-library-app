/*
 * JNI bridge between Kotlin (TinyAsrBridge) and Rust staticlib libtinyasr.a (dkaraush/tinyasr).
 * Uses jbyteArray for UTF-8 returns to avoid ART Modified-UTF-8 crashes on supplementary Unicode.
 */
#define _GNU_SOURCE
#include <jni.h>
#include <sched.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "tinyasr.h"

static void throw_runtime(JNIEnv *env, const char *msg) {
  jclass cls = (*env)->FindClass(env, "java/lang/RuntimeException");
  if (cls != NULL) {
    (*env)->ThrowNew(env, cls, msg ? msg : "TinyASR native error");
  }
}

static jbyteArray cstr_to_utf8_bytes(JNIEnv *env, const char *s) {
  if (s == NULL) return NULL;
  size_t len = strlen(s);
  jbyteArray arr = (*env)->NewByteArray(env, (jsize)len);
  if (arr == NULL) return NULL;
  if (len > 0) {
    (*env)->SetByteArrayRegion(env, arr, 0, (jsize)len, (const jbyte *)s);
  }
  return arr;
}

/* Official big-core pinning helper from tinyasr.h */
static int pin_to_big_cores(void) {
  int cap[CPU_SETSIZE];
  int n = 0;
  int max_cap = 0;
  int big = 0;
  for (; n < CPU_SETSIZE; n++) {
    char path[64];
    snprintf(path, sizeof(path), "/sys/devices/system/cpu/cpu%d/cpu_capacity", n);
    FILE *f = fopen(path, "r");
    if (f == NULL) break;
    if (fscanf(f, "%d", &cap[n]) != 1) cap[n] = 0;
    fclose(f);
    if (cap[n] > max_cap) max_cap = cap[n];
  }
  cpu_set_t set;
  CPU_ZERO(&set);
  for (int i = 0; i < n; i++) {
    if (max_cap > 0 && cap[i] * 10 >= max_cap * 9) {
      CPU_SET(i, &set);
      big++;
    }
  }
  if (big > 0) {
    sched_setaffinity(0, sizeof(set), &set);
  }
  return big;
}

JNIEXPORT jint JNICALL
Java_io_github_irikana_shepherdlibrary_asr_TinyAsrBridge_nativeVersion(JNIEnv *env, jclass clazz) {
  (void)env;
  (void)clazz;
  return (jint)tinyasr_version();
}

JNIEXPORT jlong JNICALL
Java_io_github_irikana_shepherdlibrary_asr_TinyAsrBridge_nativeLoadFile(
    JNIEnv *env, jclass clazz, jstring jAsrPath, jstring jVadPath, jstring jParaPath) {
  (void)clazz;
  if (jAsrPath == NULL || jVadPath == NULL) {
    throw_runtime(env, "Missing ASR or VAD model path");
    return 0;
  }
  const char *asr_path = (*env)->GetStringUTFChars(env, jAsrPath, NULL);
  const char *vad_path = (*env)->GetStringUTFChars(env, jVadPath, NULL);
  const char *para_path = jParaPath != NULL ? (*env)->GetStringUTFChars(env, jParaPath, NULL) : NULL;

  char err[512];
  memset(err, 0, sizeof(err));
  tinyasr_models *m = tinyasr_load_file(asr_path, vad_path, err, sizeof(err));
  if (m != NULL) {
    if (para_path != NULL && para_path[0] != '\0') {
      char para_err[256];
      memset(para_err, 0, sizeof(para_err));
      /* Paragraph model is optional; ignore failure so recognition still works */
      tinyasr_set_para_file(m, para_path, para_err, sizeof(para_err));
    }
    int big = pin_to_big_cores();
    tinyasr_set_threads(m, (uint32_t)(big > 0 ? big : 2));
  }

  (*env)->ReleaseStringUTFChars(env, jAsrPath, asr_path);
  (*env)->ReleaseStringUTFChars(env, jVadPath, vad_path);
  if (jParaPath != NULL && para_path != NULL) {
    (*env)->ReleaseStringUTFChars(env, jParaPath, para_path);
  }

  if (m == NULL) {
    throw_runtime(env, err[0] ? err : "tinyasr_load_file failed");
    return 0;
  }
  return (jlong)(uintptr_t)m;
}

JNIEXPORT void JNICALL
Java_io_github_irikana_shepherdlibrary_asr_TinyAsrBridge_nativeFree(
    JNIEnv *env, jclass clazz, jlong modelsPtr) {
  (void)env;
  (void)clazz;
  if (modelsPtr != 0) {
    tinyasr_free((tinyasr_models *)(uintptr_t)modelsPtr);
  }
}

JNIEXPORT jlong JNICALL
Java_io_github_irikana_shepherdlibrary_asr_TinyAsrBridge_nativeSessionNew(
    JNIEnv *env, jclass clazz, jlong modelsPtr, jstring jLang, jint beam, jint lowCpu) {
  (void)clazz;
  if (modelsPtr == 0 || jLang == NULL) {
    throw_runtime(env, "TinyASR model not loaded or language missing");
    return 0;
  }
  pin_to_big_cores();
  const char *lang = (*env)->GetStringUTFChars(env, jLang, NULL);
  char err[512];
  memset(err, 0, sizeof(err));
  tinyasr_session *s = tinyasr_session_new(
      (const tinyasr_models *)(uintptr_t)modelsPtr,
      lang,
      NULL,
      (uint32_t)(beam < 0 ? 0 : beam),
      lowCpu ? 1 : 0,
      err,
      sizeof(err));
  (*env)->ReleaseStringUTFChars(env, jLang, lang);
  if (s == NULL) {
    throw_runtime(env, err[0] ? err : "tinyasr_session_new failed");
    return 0;
  }
  return (jlong)(uintptr_t)s;
}

JNIEXPORT jbyteArray JNICALL
Java_io_github_irikana_shepherdlibrary_asr_TinyAsrBridge_nativeSessionPush(
    JNIEnv *env, jclass clazz, jlong sessionPtr, jfloatArray jPcm, jint length) {
  (void)clazz;
  if (sessionPtr == 0 || jPcm == NULL || length <= 0) return NULL;
  jfloat *pcm = (*env)->GetFloatArrayElements(env, jPcm, NULL);
  if (pcm == NULL) return NULL;
  const char *json = tinyasr_session_push((tinyasr_session *)(uintptr_t)sessionPtr, pcm, (size_t)length);
  (*env)->ReleaseFloatArrayElements(env, jPcm, pcm, JNI_ABORT);
  return cstr_to_utf8_bytes(env, json);
}

JNIEXPORT jbyteArray JNICALL
Java_io_github_irikana_shepherdlibrary_asr_TinyAsrBridge_nativeSessionFinish(
    JNIEnv *env, jclass clazz, jlong sessionPtr) {
  (void)clazz;
  if (sessionPtr == 0) return NULL;
  const char *json = tinyasr_session_finish((tinyasr_session *)(uintptr_t)sessionPtr);
  return cstr_to_utf8_bytes(env, json);
}

JNIEXPORT void JNICALL
Java_io_github_irikana_shepherdlibrary_asr_TinyAsrBridge_nativeSessionFree(
    JNIEnv *env, jclass clazz, jlong sessionPtr) {
  (void)env;
  (void)clazz;
  if (sessionPtr != 0) {
    tinyasr_session_free((tinyasr_session *)(uintptr_t)sessionPtr);
  }
}

JNIEXPORT jlong JNICALL
Java_io_github_irikana_shepherdlibrary_asr_TinyAsrBridge_nativeFileNew(
    JNIEnv *env, jclass clazz, jlong modelsPtr, jstring jLang, jint beam) {
  (void)clazz;
  if (modelsPtr == 0 || jLang == NULL) {
    throw_runtime(env, "TinyASR model not loaded or language missing");
    return 0;
  }
  pin_to_big_cores();
  const char *lang = (*env)->GetStringUTFChars(env, jLang, NULL);
  char err[512];
  memset(err, 0, sizeof(err));
  tinyasr_file *f = tinyasr_file_new(
      (const tinyasr_models *)(uintptr_t)modelsPtr,
      lang,
      (uint32_t)(beam < 0 ? 0 : beam),
      err,
      sizeof(err));
  (*env)->ReleaseStringUTFChars(env, jLang, lang);
  if (f == NULL) {
    throw_runtime(env, err[0] ? err : "tinyasr_file_new failed");
    return 0;
  }
  return (jlong)(uintptr_t)f;
}

JNIEXPORT void JNICALL
Java_io_github_irikana_shepherdlibrary_asr_TinyAsrBridge_nativeFilePush(
    JNIEnv *env, jclass clazz, jlong filePtr, jfloatArray jPcm, jint length) {
  (void)clazz;
  if (filePtr == 0 || jPcm == NULL || length <= 0) return;
  jfloat *pcm = (*env)->GetFloatArrayElements(env, jPcm, NULL);
  if (pcm == NULL) return;
  tinyasr_file_push((tinyasr_file *)(uintptr_t)filePtr, pcm, (size_t)length);
  (*env)->ReleaseFloatArrayElements(env, jPcm, pcm, JNI_ABORT);
}

JNIEXPORT void JNICALL
Java_io_github_irikana_shepherdlibrary_asr_TinyAsrBridge_nativeFileFinish(
    JNIEnv *env, jclass clazz, jlong filePtr) {
  (void)env;
  (void)clazz;
  if (filePtr != 0) {
    tinyasr_file_finish((tinyasr_file *)(uintptr_t)filePtr);
  }
}

JNIEXPORT jbyteArray JNICALL
Java_io_github_irikana_shepherdlibrary_asr_TinyAsrBridge_nativeFileNext(
    JNIEnv *env, jclass clazz, jlong filePtr) {
  (void)clazz;
  if (filePtr == 0) return NULL;
  const char *json = tinyasr_file_next((tinyasr_file *)(uintptr_t)filePtr);
  return cstr_to_utf8_bytes(env, json);
}

JNIEXPORT jfloat JNICALL
Java_io_github_irikana_shepherdlibrary_asr_TinyAsrBridge_nativeFileProgress(
    JNIEnv *env, jclass clazz, jlong filePtr) {
  (void)env;
  (void)clazz;
  if (filePtr == 0) return -1.0f;
  return (jfloat)tinyasr_file_progress((const tinyasr_file *)(uintptr_t)filePtr);
}

JNIEXPORT void JNICALL
Java_io_github_irikana_shepherdlibrary_asr_TinyAsrBridge_nativeFileFree(
    JNIEnv *env, jclass clazz, jlong filePtr) {
  (void)env;
  (void)clazz;
  if (filePtr != 0) {
    tinyasr_file_free((tinyasr_file *)(uintptr_t)filePtr);
  }
}
