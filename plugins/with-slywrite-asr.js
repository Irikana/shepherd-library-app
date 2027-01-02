/**
 * Expo Config Plugin: wires SlyWrite's local dual-engine offline ASR module
 * (TinyASR JNI + Sherpa-ONNX AAR) into the generated Android project during `expo prebuild --clean`.
 *
 * Zero extra npm native dependencies required.
 */
const fs = require('fs');
const path = require('path');
const {
  withAndroidManifest,
  withAppBuildGradle,
  withGradleProperties,
  withMainApplication,
  withDangerousMod,
} = require('expo/config-plugins');

const PKG_PATH = 'io/github/irikana/shepherdlibrary/asr';
const IMPORT_LINE = 'import io.github.irikana.shepherdlibrary.asr.SlyWriteAsrPackage';

function copyDirFiles(srcDir, dstDir, filterExt) {
  if (!fs.existsSync(srcDir)) return;
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const src = path.join(srcDir, entry.name);
    const dst = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyDirFiles(src, dst, filterExt);
    } else if (!filterExt || entry.name.endsWith(filterExt)) {
      fs.copyFileSync(src, dst);
    }
  }
}

function withSlyWriteAsr(config) {
  // 1. Ensure RECORD_AUDIO permission in AndroidManifest.xml
  config = withAndroidManifest(config, (cfg) => {
    const manifest = cfg.modResults.manifest;
    if (!manifest['uses-permission']) {
      manifest['uses-permission'] = [];
    }
    const perm = 'android.permission.RECORD_AUDIO';
    const exists = manifest['uses-permission'].some((p) => p?.$?.['android:name'] === perm);
    if (!exists) {
      manifest['uses-permission'].push({ $: { 'android:name': perm } });
    }
    return cfg;
  });

  // 2. Limit React Native native builds to arm64-v8a so APK stays compact and matches libtinyasr_jni.so
  config = withGradleProperties(config, (cfg) => {
    const key = 'reactNativeArchitectures';
    const existing = cfg.modResults.find((item) => item.type === 'property' && item.key === key);
    if (existing) {
      existing.value = 'arm64-v8a';
    } else {
      cfg.modResults.push({ type: 'property', key, value: 'arm64-v8a' });
    }
    return cfg;
  });

  // 3. Wire sherpa-onnx.aar and abiFilters in android/app/build.gradle
  config = withAppBuildGradle(config, (cfg) => {
    let contents = cfg.modResults.contents;

    // Add ndk abiFilters inside defaultConfig so sherpa-onnx.aar strips non-arm64 ABIs
    if (!contents.includes('abiFilters "arm64-v8a"')) {
      contents = contents.replace(
        /(defaultConfig\s*\{)/,
        `$1\n        ndk {\n            abiFilters "arm64-v8a"\n        }`
      );
    }

    // Add local sherpa-onnx.aar dependency
    if (!contents.includes('libs/sherpa-onnx.aar')) {
      contents = contents.replace(
        /(dependencies\s*\{)/,
        `$1\n    implementation files("libs/sherpa-onnx.aar")`
      );
    }

    cfg.modResults.contents = contents;
    return cfg;
  });

  // 4. Register SlyWriteAsrPackage in MainApplication.kt
  config = withMainApplication(config, (cfg) => {
    let contents = cfg.modResults.contents;

    if (!contents.includes(IMPORT_LINE)) {
      contents = contents.replace(
        /(package\s+[\w.]+\s*\n)/,
        `$1${IMPORT_LINE}\n`
      );
    }

    if (!contents.includes('SlyWriteAsrPackage()')) {
      if (contents.includes('PackageList(this).packages.apply {')) {
        contents = contents.replace(
          'PackageList(this).packages.apply {',
          'PackageList(this).packages.apply {\n              add(SlyWriteAsrPackage())'
        );
      } else if (contents.includes('val packages = PackageList(this).packages')) {
        contents = contents.replace(
          'val packages = PackageList(this).packages',
          'val packages = PackageList(this).packages\n          packages.add(SlyWriteAsrPackage())'
        );
      } else {
        throw new Error('[with-slywrite-asr] Unable to locate PackageList block in MainApplication.kt');
      }
    }

    cfg.modResults.contents = contents;
    return cfg;
  });

  // 5. Copy Kotlin sources, sherpa-onnx.aar, and libtinyasr_jni.so into android/app/
  config = withDangerousMod(config, [
    'android',
    async (cfg) => {
      const projectRoot = cfg.modRequest.projectRoot;
      const androidRoot = cfg.modRequest.platformProjectRoot;

      const srcKtDir = path.join(projectRoot, 'native', 'android', 'asr');
      if (!fs.existsSync(srcKtDir)) {
        throw new Error(`[with-slywrite-asr] Missing Kotlin source directory: ${srcKtDir}`);
      }
      const dstKtDir = path.join(androidRoot, 'app', 'src', 'main', 'java', PKG_PATH);
      copyDirFiles(srcKtDir, dstKtDir, '.kt');

      const srcAar = path.join(projectRoot, 'native', 'android', 'libs', 'sherpa-onnx.aar');
      const dstAarDir = path.join(androidRoot, 'app', 'libs');
      if (fs.existsSync(srcAar)) {
        fs.mkdirSync(dstAarDir, { recursive: true });
        fs.copyFileSync(srcAar, path.join(dstAarDir, 'sherpa-onnx.aar'));
      } else {
        console.warn('[with-slywrite-asr] Warning: native/android/libs/sherpa-onnx.aar not found yet');
      }

      const srcJniDir = path.join(projectRoot, 'native', 'android', 'jniLibs');
      const dstJniDir = path.join(androidRoot, 'app', 'src', 'main', 'jniLibs');
      copyDirFiles(srcJniDir, dstJniDir, '.so');

      return cfg;
    },
  ]);

  return config;
}

module.exports = withSlyWriteAsr;
