// 仓库资产与图片选择器弹窗（任务 7）
// 支持浏览仓库目录（image/、library/、knowledge-hall/ 等）、上传新图片到 image/、
// 自动计算相对路径、预览缩略图、调整图片显示宽度后插入正文或图片块
import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { listDir, putFile } from '../lib/github-client';
import { SITE_BASE_URL } from '../lib/config';
import { encodePath } from '../lib/path-codec';
import type { RepoContentItem } from '../types';
import { SPACING, useTheme, type Palette } from '../theme';

const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp']);
const WIDTH_PRESETS = ['默认', '25%', '50%', '75%', '100%', '自定义'];

function isImageName(name: string): boolean {
  const idx = name.lastIndexOf('.');
  if (idx < 0) return false;
  return IMAGE_EXTS.has(name.slice(idx + 1).toLowerCase());
}

/** 根据当前文章所在目录（如 library/paper）计算指向仓库目标文件的相对路径 */
export function computeRelativeAssetPath(fromDir: string, targetRepoPath: string): string {
  const fromParts = (fromDir || '').split('/').filter(Boolean);
  const toParts = (targetRepoPath || '').split('/').filter(Boolean);
  let common = 0;
  while (common < fromParts.length && common < toParts.length && fromParts[common] === toParts[common]) {
    common++;
  }
  const ups = '../'.repeat(fromParts.length - common);
  const rest = toParts.slice(common).join('/');
  return ups + rest || './';
}

export interface AssetPickResult {
  kind: 'image' | 'link';
  repoPath: string;
  relPath: string;
  altOrLabel: string;
  width: string;
}

interface AssetPickerModalProps {
  visible: boolean;
  /** 当前文章所在目录（相对于仓库根，如 library/paper 或 knowledge-hall/categories/phenomenon） */
  currentDir: string;
  /** 默认打开的过滤模式 */
  initialScope?: 'image' | 'library' | 'knowledge-hall' | '';
  onClose: () => void;
  onSelect: (result: AssetPickResult) => void;
}

export function AssetPickerModal({
  visible,
  currentDir,
  initialScope = 'image',
  onClose,
  onSelect,
}: AssetPickerModalProps) {
  const { colors } = useTheme();
  const s = createStyles(colors);

  const [dir, setDir] = useState<string>(initialScope);
  const [items, setItems] = useState<RepoContentItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [picked, setPicked] = useState<RepoContentItem | null>(null);
  const [altText, setAltText] = useState('');
  const [widthPreset, setWidthPreset] = useState('默认');
  const [customWidth, setCustomWidth] = useState('400px');
  const [uploading, setUploading] = useState(false);

  const fetchDirectory = useCallback(async (targetDir: string) => {
    setLoading(true);
    setError(null);
    try {
      const list = await listDir(targetDir);
      const sorted = [...list].sort((a, b) => {
        if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
        return a.name.localeCompare(b.name, 'zh-Hans-CN');
      });
      setItems(sorted);
    } catch (e) {
      setError((e as Error).message);
      setItems([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!visible) return;
    setPicked(null);
    setAltText('');
    setWidthPreset('默认');
    setSearch('');
    setDir(initialScope);
    void fetchDirectory(initialScope);
  }, [visible, initialScope, fetchDirectory]);

  const navigateTo = (nextDir: string) => {
    setDir(nextDir);
    setPicked(null);
    void fetchDirectory(nextDir);
  };

  const goParent = () => {
    if (!dir) return;
    const parts = dir.split('/').filter(Boolean);
    parts.pop();
    navigateTo(parts.join('/'));
  };

  const handleUploadLocalImage = async () => {
    try {
      const res = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        quality: 1,
        base64: true,
      });
      if (res.canceled || !res.assets?.length) return;
      const asset = res.assets[0];
      if (!asset.base64) {
        Alert.alert('选图失败', '未能读取图片数据，请换一张重试。');
        return;
      }
      const extMatch = (asset.fileName || asset.uri || '').match(/\.([a-zA-Z0-9]+)(?:\?|$)/);
      const ext = (extMatch?.[1] || 'png').toLowerCase();
      const stamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14);
      const targetFolder = dir.startsWith('image') ? dir : 'image';
      const fileName = `img_${stamp}.${ext}`;
      const uploadPath = `${targetFolder}/${fileName}`;
      setUploading(true);
      await putFile(uploadPath, asset.base64, {
        message: `上传文章配图：${uploadPath}（移动端 App）`,
        contentIsBase64: true,
      });
      setUploading(false);
      const created: RepoContentItem = {
        name: fileName,
        path: uploadPath,
        sha: '',
        size: 0,
        type: 'file',
        download_url: `${SITE_BASE_URL}/${encodePath(uploadPath)}`,
      };
      setPicked(created);
      setAltText(fileName.replace(/\.[^.]+$/, ''));
      if (dir === targetFolder) void fetchDirectory(dir);
    } catch (e) {
      setUploading(false);
      Alert.alert('上传失败', (e as Error).message);
    }
  };

  const confirmSelection = () => {
    if (!picked) return;
    const targetPath = picked.path || (dir ? `${dir}/${picked.name}` : picked.name);
    const relPath = computeRelativeAssetPath(currentDir, targetPath);
    const isImg = isImageName(picked.name);
    const finalWidth =
      widthPreset === '默认'
        ? ''
        : widthPreset === '自定义'
          ? customWidth.trim()
          : widthPreset;
    onSelect({
      kind: isImg ? 'image' : 'link',
      repoPath: targetPath,
      relPath,
      altOrLabel: altText.trim() || picked.name.replace(/\.[^.]+$/, ''),
      width: isImg ? finalWidth : '',
    });
    onClose();
  };

  const q = search.trim().toLowerCase();
  const visibleItems = q
    ? items.filter((it) => it.name.toLowerCase().includes(q))
    : items;

  const pickedIsImage = picked ? isImageName(picked.name) : false;
  const pickedPreviewUri = picked
    ? picked.download_url || `${SITE_BASE_URL}/${encodePath(picked.path)}`
    : null;

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={s.overlay}>
        <View style={s.panel}>
          <View style={s.head}>
            <Text style={s.title}>图书馆资产与图片索引</Text>
            <Pressable style={s.closeIconBtn} onPress={onClose}>
              <Text style={s.closeIconText}>×</Text>
            </Pressable>
          </View>

          {/* 快捷根目录切换 */}
          <View style={s.quickRow}>
            {[
              { label: '图片 image/', val: 'image' },
              { label: '文章 library/', val: 'library' },
              { label: '词条 knowledge/', val: 'knowledge-hall' },
              { label: '仓库根目录', val: '' },
            ].map((sc) => (
              <Pressable
                key={sc.val || 'root'}
                style={[s.scopeChip, dir === sc.val && s.scopeChipActive]}
                onPress={() => navigateTo(sc.val)}
              >
                <Text style={[s.scopeText, dir === sc.val && s.scopeTextActive]}>{sc.label}</Text>
              </Pressable>
            ))}
          </View>

          {/* 当前路径 + 返回上级 + 上传图片 */}
          <View style={s.pathBar}>
            <Pressable
              style={[s.upBtn, !dir && s.btnDisabled]}
              onPress={goParent}
              disabled={!dir}
            >
              <Text style={s.upBtnText}>← 上级</Text>
            </Pressable>
            <Text style={s.pathText} numberOfLines={1}>
              /{dir || ''}
            </Text>
            <Pressable
              style={[s.uploadBtn, uploading && s.btnDisabled]}
              onPress={handleUploadLocalImage}
              disabled={uploading}
            >
              <Text style={s.uploadBtnText}>{uploading ? '上传中…' : '+ 传新图'}</Text>
            </Pressable>
          </View>

          <TextInput
            style={s.searchInput}
            value={search}
            onChangeText={setSearch}
            placeholder="筛选当前目录文件名…"
            placeholderTextColor={colors.textLight}
            autoCapitalize="none"
            autoCorrect={false}
          />

          {loading ? (
            <View style={s.centerBox}>
              <ActivityIndicator color={colors.accent} />
              <Text style={s.hintText}>正在读取仓库目录…</Text>
            </View>
          ) : error ? (
            <View style={s.centerBox}>
              <Text style={s.errorText}>{error}</Text>
              <Pressable style={s.retryBtn} onPress={() => fetchDirectory(dir)}>
                <Text style={s.retryText}>重试</Text>
              </Pressable>
            </View>
          ) : (
            <ScrollView style={s.list} keyboardShouldPersistTaps="handled">
              {visibleItems.map((it) => {
                const isDir = it.type === 'dir';
                const active = picked?.path === it.path;
                const img = !isDir && isImageName(it.name);
                return (
                  <Pressable
                    key={it.path || it.name}
                    style={[s.row, active && s.rowActive]}
                    onPress={() => {
                      if (isDir) {
                        navigateTo(it.path || (dir ? `${dir}/${it.name}` : it.name));
                      } else {
                        setPicked(it);
                        setAltText(it.name.replace(/\.[^.]+$/, ''));
                      }
                    }}
                  >
                    <Text style={s.rowIcon}>{isDir ? '[目录]' : img ? '[图片]' : '[文件]'}</Text>
                    <Text style={[s.rowName, active && s.rowNameActive]} numberOfLines={1}>
                      {it.name}
                    </Text>
                    {!isDir && it.size > 0 && (
                      <Text style={s.rowSize}>{(it.size / 1024).toFixed(1)}KB</Text>
                    )}
                  </Pressable>
                );
              })}
              {!visibleItems.length && (
                <Text style={s.emptyText}>当前目录没有匹配项</Text>
              )}
            </ScrollView>
          )}

          {/* 已选资产配置面板（预览 + 描述 + 尺寸调整） */}
          {picked && (
            <View style={s.configBox}>
              <View style={s.configHeader}>
                {pickedIsImage && pickedPreviewUri ? (
                  <Image source={{ uri: pickedPreviewUri }} style={s.thumb} resizeMode="contain" />
                ) : null}
                <View style={{ flex: 1 }}>
                  <Text style={s.pickedTitle} numberOfLines={1}>
                    {picked.name}
                  </Text>
                  <Text style={s.pickedRel} numberOfLines={1}>
                    引用路径：{computeRelativeAssetPath(currentDir, picked.path || picked.name)}
                  </Text>
                </View>
              </View>

              <TextInput
                style={s.altInput}
                value={altText}
                onChangeText={setAltText}
                placeholder={pickedIsImage ? '图片描述 (alt)' : '链接显示文字'}
                placeholderTextColor={colors.textLight}
              />

              {pickedIsImage && (
                <>
                  <Text style={s.sizeLabel}>图片显示宽度</Text>
                  <View style={s.presetRow}>
                    {WIDTH_PRESETS.map((p) => (
                      <Pressable
                        key={p}
                        style={[s.presetChip, widthPreset === p && s.presetChipActive]}
                        onPress={() => setWidthPreset(p)}
                      >
                        <Text style={[s.presetText, widthPreset === p && s.presetTextActive]}>{p}</Text>
                      </Pressable>
                    ))}
                  </View>
                  {widthPreset === '自定义' && (
                    <TextInput
                      style={s.altInput}
                      value={customWidth}
                      onChangeText={setCustomWidth}
                      placeholder="例如 360px 或 65%"
                      placeholderTextColor={colors.textLight}
                      autoCapitalize="none"
                    />
                  )}
                </>
              )}

              <Pressable style={s.insertBtn} onPress={confirmSelection}>
                <Text style={s.insertBtnText}>
                  {pickedIsImage ? '插入图片到正文' : '插入站内链接到正文'}
                </Text>
              </Pressable>
            </View>
          )}
        </View>
      </View>
    </Modal>
  );
}

const createStyles = (COLORS: Palette) =>
  StyleSheet.create({
    overlay: {
      flex: 1,
      backgroundColor: 'rgba(0,0,0,0.45)',
      justifyContent: 'flex-end',
    },
    panel: {
      backgroundColor: COLORS.bg,
      borderTopWidth: 1,
      borderColor: COLORS.border,
      maxHeight: '88%',
      padding: SPACING.md,
    },
    head: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      marginBottom: SPACING.xs,
    },
    title: { fontSize: 16, fontWeight: '700', color: COLORS.text },
    closeIconBtn: { paddingHorizontal: 8, paddingVertical: 2 },
    closeIconText: { fontSize: 22, color: COLORS.textLight, lineHeight: 24 },
    quickRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 6,
      marginBottom: SPACING.xs,
    },
    scopeChip: {
      borderWidth: 1,
      borderColor: COLORS.border,
      paddingHorizontal: 8,
      paddingVertical: 4,
      backgroundColor: COLORS.bgSubtle,
    },
    scopeChipActive: { borderColor: COLORS.accent, backgroundColor: COLORS.accent },
    scopeText: { fontSize: 11, color: COLORS.textSecondary },
    scopeTextActive: { color: '#fff', fontWeight: '600' },
    pathBar: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: SPACING.xs,
      marginBottom: SPACING.xs,
    },
    upBtn: {
      borderWidth: 1,
      borderColor: COLORS.border,
      paddingHorizontal: 8,
      paddingVertical: 4,
      backgroundColor: COLORS.bgSubtle,
    },
    upBtnText: { fontSize: 12, color: COLORS.textSecondary },
    pathText: { flex: 1, fontSize: 12, color: COLORS.textLight },
    uploadBtn: {
      borderWidth: 1,
      borderColor: COLORS.accent,
      paddingHorizontal: 8,
      paddingVertical: 4,
      backgroundColor: COLORS.infoBg,
    },
    uploadBtnText: { fontSize: 12, color: COLORS.accent, fontWeight: '600' },
    btnDisabled: { opacity: 0.45 },
    searchInput: {
      borderWidth: 1,
      borderColor: COLORS.border,
      paddingHorizontal: SPACING.sm,
      paddingVertical: 6,
      fontSize: 13,
      color: COLORS.text,
      backgroundColor: COLORS.bgSubtle,
      marginBottom: SPACING.xs,
    },
    list: { maxHeight: 210, borderWidth: 1, borderColor: COLORS.border },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: SPACING.sm,
      paddingVertical: 8,
      borderBottomWidth: 1,
      borderColor: COLORS.border,
      gap: 6,
    },
    rowActive: { backgroundColor: COLORS.infoBg },
    rowIcon: { fontSize: 11, color: COLORS.textLight, fontFamily: 'monospace' },
    rowName: { flex: 1, fontSize: 13, color: COLORS.text },
    rowNameActive: { color: COLORS.accent, fontWeight: '600' },
    rowSize: { fontSize: 11, color: COLORS.textLight },
    centerBox: { padding: SPACING.lg, alignItems: 'center', gap: SPACING.xs },
    hintText: { fontSize: 12, color: COLORS.textLight },
    errorText: { fontSize: 12, color: COLORS.danger, textAlign: 'center' },
    retryBtn: {
      borderWidth: 1,
      borderColor: COLORS.accent,
      paddingHorizontal: 12,
      paddingVertical: 4,
    },
    retryText: { fontSize: 12, color: COLORS.accent },
    emptyText: { padding: SPACING.md, textAlign: 'center', fontSize: 12, color: COLORS.textLight },
    configBox: {
      marginTop: SPACING.sm,
      borderWidth: 1,
      borderColor: COLORS.border,
      backgroundColor: COLORS.bgSubtle,
      padding: SPACING.sm,
    },
    configHeader: { flexDirection: 'row', alignItems: 'center', gap: SPACING.sm, marginBottom: SPACING.xs },
    thumb: { width: 52, height: 52, borderWidth: 1, borderColor: COLORS.border, backgroundColor: COLORS.bg },
    pickedTitle: { fontSize: 13, fontWeight: '600', color: COLORS.text },
    pickedRel: { fontSize: 11, color: COLORS.textLight, marginTop: 2 },
    altInput: {
      borderWidth: 1,
      borderColor: COLORS.border,
      backgroundColor: COLORS.bg,
      paddingHorizontal: SPACING.sm,
      paddingVertical: 5,
      fontSize: 13,
      color: COLORS.text,
      marginBottom: SPACING.xs,
    },
    sizeLabel: { fontSize: 12, color: COLORS.textSecondary, marginBottom: 4 },
    presetRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: SPACING.xs },
    presetChip: {
      borderWidth: 1,
      borderColor: COLORS.border,
      paddingHorizontal: 8,
      paddingVertical: 4,
      backgroundColor: COLORS.bg,
    },
    presetChipActive: { borderColor: COLORS.accent, backgroundColor: COLORS.accent },
    presetText: { fontSize: 11, color: COLORS.textSecondary },
    presetTextActive: { color: '#fff', fontWeight: '600' },
    insertBtn: {
      backgroundColor: COLORS.accent,
      paddingVertical: 9,
      alignItems: 'center',
      marginTop: 2,
    },
    insertBtnText: { color: '#fff', fontSize: 13, fontWeight: '600' },
  });
