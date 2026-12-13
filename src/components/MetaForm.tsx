// 撰写元数据表单（统一条目类型）
// entryType==='article'：双标题 + 作者 + 日期 + 性质 + 分类 + 新闻开关 + 标签 + 补充说明 + 脚注 + 隐藏
// entryType==='knowledge'：双标题 + 近义词/别称 + 知识分类 + 日期（词条是文章的一种，共用同一份表单与同一套锁定/滚动逻辑）
import React, { useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { SPACING, useTheme, type Palette } from '../theme';
import { useComposeStore } from '../store/compose-store';
import { useConfigStore } from '../store/config-store';
import { TagChips } from './TagChips';
import { DatePickerModal } from './DatePickerModal';
import { TimePickerModal } from './TimePickerModal';
import { KNOWLEDGE_CATEGORIES } from '../templates/knowledge-entry';
import { toCamelCaseFileSlug } from '../lib/path-codec';
import { buildArticleFileSlug, generateArticleId, sanitizeArticleId } from '../lib/article-id';
import { useKeyboardFocusController } from '../lib/keyboard-focus';
import type { ArticleType, KnowledgeCategory } from '../types';

/** 文章性质（区别于文章分类：library/ 下每个子目录是一个分类） */
const ARTICLE_TYPES: ArticleType[] = ['录音文章', '手写文章', '信息文章', '实验性文章'];

/** 知识馆分类（顺序与词条页侧边栏一致） */
const KNOWLEDGE_CATEGORY_KEYS = Object.keys(KNOWLEDGE_CATEGORIES) as KnowledgeCategory[];

interface MetaFormProps {
  /** 可选：新闻发布页的附加区块 */
  extra?: React.ReactNode;
  /** 恢复滚动位置（切换标签页时传入上次位置，仅首次挂载时应用） */
  scrollPosition?: number;
  /** 滚动位置变化回调（用于保存浏览进度） */
  onScroll?: (y: number) => void;
}

export function MetaForm({ extra, scrollPosition, onScroll }: MetaFormProps) {
  const { form, setField, toggleTag, setArticleType, locked } = useComposeStore();
  // 分类与标签支持用户自定义（配置同步自仓库 slywrite-config.json）
  const categories = useConfigStore((s) => s.categories);
  const allTags = useConfigStore((s) => s.tags);
  const { colors } = useTheme();
  const s = createStyles(colors);
  /** 词条会话：只渲染词条信息块，文章专属字段（性质/分类/新闻/标签/脚注/隐藏…）整体不出现 */
  const isKnowledge = form.entryType === 'knowledge';
  const [datePickerVisible, setDatePickerVisible] = useState(false);
  const [timePickerVisible, setTimePickerVisible] = useState(false);
  const scrollRef = useRef<ScrollView>(null);
  const localScrollRef = useRef(0);
  const restoredRef = useRef(false);
  const kbFocus = useKeyboardFocusController(scrollRef, localScrollRef);

  // 锁定状态下只读（防误触）
  const lockedMeta = locked.meta;

  // 恢复上次浏览位置（仅首次挂载时应用一次，避免与用户滚动互相覆盖）
  const onLayout = () => {
    if (!restoredRef.current && scrollPosition && scrollPosition > 0) {
      restoredRef.current = true;
      requestAnimationFrame(() => {
        scrollRef.current?.scrollTo({ y: scrollPosition, animated: false });
      });
    }
  };

  const handleScroll = (e: { nativeEvent: { contentOffset: { y: number } } }) => {
    localScrollRef.current = e.nativeEvent.contentOffset.y;
    onScroll?.(e.nativeEvent.contentOffset.y);
  };

  const updateFootnote = (index: number, text: string) => {
    const next = [...form.footnotes];
    next[index] = text;
    setField('footnotes', next);
  };

  const removeFootnote = (index: number) => {
    const next = [...form.footnotes];
    next.splice(index, 1);
    setField('footnotes', next);
  };

  const bottomPad = kbFocus.keyboardVisible
    ? Math.max(SPACING.xl + 48, Math.round(kbFocus.keyboardHeight * 0.55) + 96)
    : SPACING.xl + 40;

  return (
    <ScrollView
      ref={scrollRef}
      style={s.container}
      contentContainerStyle={[s.content, { paddingBottom: bottomPad }]}
      onLayout={onLayout}
      onScroll={handleScroll}
      onScrollBeginDrag={kbFocus.markManualScroll}
      scrollEventThrottle={32}
      keyboardShouldPersistTaps="always"
      keyboardDismissMode="none"
    >
      {/* 标题（中文） */}
      <Text style={s.label}>{isKnowledge ? '词条标题 *' : '标题 *'}</Text>
      <TextInput
        style={s.input}
        value={form.title}
        onTouchStart={(e) => kbFocus.recordTapY(e.nativeEvent.pageY)}
        onFocus={(e) => kbFocus.notifyInputFocus({ node: e.target as unknown as TextInput })}
        onChangeText={(v) => setField('title', v)}
        placeholder={isKnowledge ? '词条中文标题（用于页面显示）' : '文章中文标题（用于页面显示）'}
        placeholderTextColor={colors.textLight}
        editable={!lockedMeta}
      />

      {/* 标题（英文，文件名） */}
      <Text style={s.label}>英文标题 *</Text>
      <TextInput
        style={s.input}
        value={form.titleEn}
        onTouchStart={(e) => kbFocus.recordTapY(e.nativeEvent.pageY)}
        onFocus={(e) => kbFocus.notifyInputFocus({ node: e.target as unknown as TextInput })}
        onChangeText={(v) => setField('titleEn', v)}
        placeholder={isKnowledge ? '英文标题（自动转为小驼峰文件名，如 inverseMethod）' : '英文标题（自动转为小驼峰文件名，如 aNewArticle）'}
        placeholderTextColor={colors.textLight}
        autoCapitalize="none"
        autoCorrect={false}
        editable={!lockedMeta}
      />
      <Text style={s.hint}>
        {(() => {
          const previewSlug = isKnowledge
            ? toCamelCaseFileSlug(form.titleEn)
            : buildArticleFileSlug(form.titleEn, form.articleId);
          const preview = previewSlug ? `实际文件名：${previewSlug}.html；` : '';
          return isKnowledge
            ? `${preview}英文标题将自动转为小驼峰文件名（knowledge-hall/categories/{分类}/${previewSlug || 'xxx'}.html）`
            : `${preview}同方向重名文章可通过下方标识符后缀自动区分，避免互相覆盖`;
        })()}
      </Text>

      {/* 文章标识符（仅文章：方案 1 {slug}-{id}.html，首次生成即锁定） */}
      {!isKnowledge && (
        <>
          <Text style={s.label}>文章标识符（防重名后缀，可选手动修改）</Text>
          <View style={s.inputRow}>
            <TextInput
              style={[s.input, s.inputFlex]}
              value={form.articleId || ''}
              onTouchStart={(e) => kbFocus.recordTapY(e.nativeEvent.pageY)}
              onFocus={(e) => kbFocus.notifyInputFocus({ node: e.target as unknown as TextInput })}
              onChangeText={(v) => setField('articleId', sanitizeArticleId(v))}
              placeholder="留空将在预览时自动按日期+标题+首字生成（仅小写字母与数字）"
              placeholderTextColor={colors.textLight}
              autoCapitalize="none"
              autoCorrect={false}
              editable={!lockedMeta}
            />
            <Pressable
              style={[s.sideBtn, lockedMeta && s.btnDisabled]}
              onPress={() => {
                const next = generateArticleId({
                  date: form.createDate,
                  title: form.title,
                  titleEn: form.titleEn,
                  bodyMarkdown: form.bodyMarkdown,
                  // 已有标识符时点「换一个」附带时间戳扰动，彻底避免同日同标题碰撞
                  salt: form.articleId ? `${Date.now().toString(36)}` : '',
                });
                setField('articleId', next);
              }}
              disabled={lockedMeta}
            >
              <Text style={s.sideBtnText}>{form.articleId ? '换一个' : '立即生成'}</Text>
            </Pressable>
          </View>
          <Text style={s.hint}>
            采用 6 位年月日 + FNV-1a Base36 短指纹（全小写英文与数字）。生成后自动锁定，后续修改正文不会改变链接。
          </Text>
        </>
      )}

      {/* 词条信息块（entryType==='knowledge'） */}
      {isKnowledge && (
        <>
          <Text style={s.label}>近义词 / 别称</Text>
          <TextInput
            style={s.input}
            value={form.aliases}
            onTouchStart={(e) => kbFocus.recordTapY(e.nativeEvent.pageY)}
            onFocus={(e) => kbFocus.notifyInputFocus({ node: e.target as unknown as TextInput })}
            onChangeText={(v) => setField('aliases', v)}
            placeholder="如：逆向法、逆向思维（多个用顿号分隔）"
            placeholderTextColor={colors.textLight}
            editable={!lockedMeta}
          />

          <Text style={s.label}>知识分类 *</Text>
          <View style={s.chipRow}>
            {KNOWLEDGE_CATEGORY_KEYS.map((k) => (
              <Pressable
                key={k}
                style={[s.chip, form.knowledgeCategory === k && s.chipActive, lockedMeta && s.btnDisabled]}
                onPress={() => setField('knowledgeCategory', k)}
                disabled={lockedMeta}
              >
                <Text style={[s.chipText, form.knowledgeCategory === k && s.chipTextActive]}>
                  {KNOWLEDGE_CATEGORIES[k].label}
                </Text>
              </Pressable>
            ))}
          </View>
          <Text style={s.hint}>
            {(KNOWLEDGE_CATEGORIES[form.knowledgeCategory] ?? KNOWLEDGE_CATEGORIES.phenomenon).desc}
          </Text>

          <Text style={s.label}>关联词条</Text>
          <TextInput
            style={[s.input, s.inputMultiline]}
            value={form.relatedEntries}
            onTouchStart={(e) => kbFocus.recordTapY(e.nativeEvent.pageY)}
            onFocus={(e) => kbFocus.notifyInputFocus({ node: e.target as unknown as TextInput, text: form.relatedEntries })}
            onChangeText={(v) => setField('relatedEntries', v)}
            placeholder={'每行一条：标题|站内相对路径.html|关系说明（可选）\n逆向法·下滑问题|../../library/paper/backwards-sliding-problem.html|同类方法的另一例'}
            placeholderTextColor={colors.textLight}
            multiline
            editable={!lockedMeta}
          />
          <Text style={s.hint}>
            每行一条，用竖线分成三段：标题|站内相对路径.html|关系说明，第三段关系说明可省略。
            路径写站内相对链接（词条页与分类页同层，写 ./xxx.html 或用 ../.. 回到站根的写法都可以），站外链接与页内 #锚点会被忽略。
            留空则自动从正文里的站内链接汇总相关词条。
            非法行（缺标题或缺路径）会被跳过，并在生成预览前提示。
          </Text>
        </>
      )}

      {/* 作者（词条页不显示作者，仅文章需要） */}
      {!isKnowledge && (
        <>
          <Text style={s.label}>作者 *</Text>
          <TextInput
            style={s.input}
            value={form.author}
            onTouchStart={(e) => kbFocus.recordTapY(e.nativeEvent.pageY)}
            onFocus={(e) => kbFocus.notifyInputFocus({ node: e.target as unknown as TextInput })}
            onChangeText={(v) => setField('author', v)}
            placeholder="作者名"
            placeholderTextColor={colors.textLight}
            editable={!lockedMeta}
          />
        </>
      )}

      {/* 创建日期 */}
      <Text style={s.label}>创建日期 *</Text>
      <View style={s.inputRow}>
        <View style={[s.input, s.inputFlex, s.dateDisplay]}>
          <Text style={form.createDate ? s.dateText : s.datePlaceholder}>
            {form.createDate || 'YYYY/MM/DD/HH/mm'}
          </Text>
        </View>
        <Pressable
          style={[s.sideBtn, lockedMeta && s.btnDisabled]}
          onPress={() => setDatePickerVisible(true)}
          disabled={lockedMeta}
        >
          <Text style={s.sideBtnText}>日历</Text>
        </Pressable>
      </View>
      <Text style={s.hint}>撰写开始时间（精确到分钟）</Text>

      {/* 发布日期 */}
      <Text style={s.label}>发布日期</Text>
      <View style={s.inputRow}>
        <View style={[s.input, s.inputFlex, s.dateDisplay, { backgroundColor: colors.bgSubtle }]}>
          <Text style={s.dateText}>
            {form.publishDate || form.createDate || 'YYYY/MM/DD/HH/mm'}
          </Text>
        </View>
        <View style={[s.sideBtn, s.btnDisabled]}>
          <Text style={s.sideBtnText}>自动</Text>
        </View>
      </View>
      <Text style={s.hint}>自动获取最后编辑时间；点击上传后自动获取最终发布时间</Text>

      {/* 文章专属信息块（entryType==='article'）：性质 / 分类 / 新闻 / 标签 / 补充说明 / 脚注 */}
      {!isKnowledge && (
        <>
      {/* 文章性质 */}
      <Text style={s.label}>文章性质 *</Text>
      <View style={s.chipRow}>
        {ARTICLE_TYPES.map((t) => (
          <Pressable
            key={t}
            style={[s.chip, form.articleType === t && s.chipActive, lockedMeta && s.btnDisabled]}
            onPress={() => setArticleType(t)}
            disabled={lockedMeta}
          >
            <Text style={[s.chipText, form.articleType === t && s.chipTextActive]}>{t}</Text>
          </Pressable>
        ))}
      </View>
      <Text style={s.hint}>文章性质指创作方式（录音/手写/信息/实验性），与文章分类（library/ 下目录）不同</Text>

      {/* 文章分类 */}
      <Text style={s.label}>文章分类 *</Text>
      <View style={s.chipRow}>
        {categories.map((c) => {
          const active = form.category === c.key;
          return (
            <Pressable
              key={c.key}
              style={[s.chip, active && s.chipActive, lockedMeta && s.btnDisabled]}
              onPress={() => setField('category', c.key)}
              disabled={lockedMeta}
            >
              <Text style={[s.chipText, active && s.chipTextActive]}>{c.label}</Text>
            </Pressable>
          );
        })}
      </View>
      <Text style={s.hint}>上传到 library/ 下对应分类目录（普通/作品/杂物/测试文章）</Text>

      {/* 在新闻板块展示（合并文章与新闻撰写） */}
      <View style={s.switchRow}>
        <View style={{ flex: 1 }}>
          <Text style={s.label}>在新闻板块展示</Text>
          <Text style={s.hint}>开启后自动添加「新闻」标签，并在发布时同步主页新闻区 / news.html / 英文主页；文章固定发布到普通文章（library/paper/）</Text>
        </View>
        <Switch
          value={form.isNews}
          onValueChange={(v) => {
            setField('isNews', v);
            const tags = [...form.tags];
            const hasNews = tags.includes('新闻');
            if (v && !hasNews) {
              // 开启：强制普通文章分类 + 补上「新闻」标签
              setField('category', 'normal');
              setField('tags', [...tags.filter((t) => t !== '无'), '新闻']);
            } else if (!v && hasNews) {
              // 关闭：移除「新闻」标签
              const next = tags.filter((t) => t !== '新闻');
              setField('tags', next);
            }
          }}
          trackColor={{ false: colors.border, true: colors.accent }}
          disabled={lockedMeta}
        />
      </View>

      {/* 录音时长（条件） */}
      {form.articleType === '录音文章' && (
        <>
          <Text style={s.label}>录音时长</Text>
          <View style={s.inputRow}>
            <TextInput
              style={[s.input, s.inputFlex]}
              value={form.recordingDuration}
              onTouchStart={(e) => kbFocus.recordTapY(e.nativeEvent.pageY)}
              onFocus={(e) => kbFocus.notifyInputFocus({ node: e.target as unknown as TextInput })}
              onChangeText={(v) => setField('recordingDuration', v)}
              placeholder="如 12:34"
              placeholderTextColor={colors.textLight}
              editable={!lockedMeta}
            />
            <Pressable
              style={[s.sideBtn, lockedMeta && s.btnDisabled]}
              onPress={() => setTimePickerVisible(true)}
              disabled={lockedMeta}
            >
              <Text style={s.sideBtnText}>小时钟</Text>
            </Pressable>
          </View>
          <Text style={s.hint}>点击「小时钟」在轮盘上选择时/分/秒，也可直接输入</Text>
        </>
      )}

      {/* 标签（颜色可设置，见 TagChips） */}
      <Text style={s.label}>标签</Text>
      <TagChips all={allTags} selected={form.tags} onToggle={toggleTag} disabled={lockedMeta} />

      {/* 补充说明 */}
      <Text style={s.label}>补充说明（可选）</Text>
      <TextInput
        style={[s.input, s.inputMultiline]}
        value={form.footerNote}
        onTouchStart={(e) => kbFocus.recordTapY(e.nativeEvent.pageY)}
        onFocus={(e) => kbFocus.notifyInputFocus({ node: e.target as unknown as TextInput, text: form.footerNote })}
        onChangeText={(v) => setField('footerNote', v)}
        placeholder="生成文章页脚的补充说明"
        placeholderTextColor={colors.textLight}
        multiline
        editable={!lockedMeta}
      />

      {/* 脚注 */}
      <Text style={s.label}>脚注（可选）</Text>
      <Text style={s.hint}>与正文中的上标脚注 [n] 对应，渲染在文章页脚（补充说明同级）。可在正文工具栏插入「脚注」标记</Text>
      {form.footnotes.map((fn, i) => (
        <View key={i} style={s.footnoteRow}>
          <Text style={s.footnoteIndex}>[{i + 1}]</Text>
          <TextInput
            style={[s.input, s.inputFlex]}
            value={fn}
            onTouchStart={(e) => kbFocus.recordTapY(e.nativeEvent.pageY)}
            onFocus={(e) => kbFocus.notifyInputFocus({ node: e.target as unknown as TextInput, text: fn })}
            onChangeText={(v) => updateFootnote(i, v)}
            placeholder={`脚注 ${i + 1} 的内容`}
            placeholderTextColor={colors.textLight}
            multiline
            editable={!lockedMeta}
          />
          <Pressable
            style={[s.footnoteDel, lockedMeta && s.btnDisabled]}
            onPress={() => removeFootnote(i)}
            disabled={lockedMeta}
          >
            <Text style={s.footnoteDelText}>删除</Text>
          </Pressable>
        </View>
      ))}
      <Pressable
        style={[s.addBtn, lockedMeta && s.btnDisabled]}
        onPress={() => setField('footnotes', [...form.footnotes, ''])}
        disabled={lockedMeta}
      >
        <Text style={s.addBtnText}>+ 添加脚注</Text>
      </Pressable>
        </>
      )}

      {/* MathJax 开关（文章与词条共用：两者都可能需要渲染公式） */}
      <View style={s.switchRow}>
        <View style={{ flex: 1 }}>
          <Text style={s.label}>含数学公式</Text>
          <Text style={s.hint}>开启后注入 MathJax 3 渲染脚本</Text>
        </View>
        <Switch
          value={form.includeMathJax}
          onValueChange={(v) => setField('includeMathJax', v)}
          trackColor={{ false: colors.border, true: colors.accent }}
          disabled={lockedMeta}
        />
      </View>

      {/* 隐藏开关（仅文章：词条的公开列表由知识馆分类页承担） */}
      {!isKnowledge && (
      <>
      <View style={s.switchRow}>
        <View style={{ flex: 1 }}>
          <Text style={s.label}>预览上线（静默预上传）</Text>
          <Text style={s.hint}>
            开启后静默上传至「预上传文章」专用子页面（library/prelaunch/），不显示在主页新闻、最新文章与主文章列表，可在首页「预上线管理」继续撰写、确认上线或回退
          </Text>
        </View>
        <Switch
          value={Boolean(form.prelaunch)}
          onValueChange={(v) => {
            setField('prelaunch', v);
            if (v && form.hidden) setField('hidden', false);
          }}
          trackColor={{ false: colors.border, true: colors.accent }}
          disabled={lockedMeta}
        />
      </View>

      <View style={s.switchRow}>
        <View style={{ flex: 1 }}>
          <Text style={s.label}>隐藏文章</Text>
          <Text style={s.hint}>隐藏后不同步 library.html 与新闻等公开列表，仅可通过站内搜索（查找按钮）找到</Text>
        </View>
        <Switch
          value={form.hidden}
          onValueChange={(v) => {
            setField('hidden', v);
            if (v && form.prelaunch) setField('prelaunch', false);
          }}
          trackColor={{ false: colors.border, true: colors.accent }}
          disabled={lockedMeta}
        />
      </View>
      </>
      )}

      {/* 附加区块（如新闻发布页的新闻选项） */}
      {extra}

      {/* 弹窗 */}
      <DatePickerModal
        visible={datePickerVisible}
        value={form.createDate}
        onConfirm={(date) => {
          setField('createDate', date);
          setDatePickerVisible(false);
        }}
        onCancel={() => setDatePickerVisible(false)}
      />
      <TimePickerModal
        visible={timePickerVisible}
        value={form.recordingDuration || ''}
        onConfirm={(duration) => {
          setField('recordingDuration', duration);
          setTimePickerVisible(false);
        }}
        onCancel={() => setTimePickerVisible(false)}
      />
    </ScrollView>
  );
}

const createStyles = (COLORS: Palette) =>
  StyleSheet.create({
    container: { flex: 1 },
    content: { padding: SPACING.md, paddingBottom: SPACING.xl },
    label: {
      fontSize: 14,
      fontWeight: '600',
      color: COLORS.textSecondary,
      marginTop: SPACING.md,
      marginBottom: SPACING.xs,
    },
    hint: { fontSize: 12, color: COLORS.textLight, marginTop: 4, lineHeight: 17 },
    input: {
      borderWidth: 1,
      borderColor: COLORS.border,
      padding: SPACING.sm + 2,
      fontSize: 15,
      color: COLORS.text,
      backgroundColor: COLORS.bg,
    },
    inputFlex: { flex: 1 },
    inputMultiline: { minHeight: 60, textAlignVertical: 'top' },
    inputRow: { flexDirection: 'row', alignItems: 'stretch' },
    dateDisplay: { justifyContent: 'center' },
    dateText: { fontSize: 15, color: COLORS.text },
    datePlaceholder: { fontSize: 15, color: COLORS.textLight },
    sideBtn: {
      borderWidth: 1,
      borderLeftWidth: 0,
      borderColor: COLORS.border,
      paddingHorizontal: SPACING.md,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: COLORS.bgMuted,
    },
    sideBtnText: { fontSize: 13, color: COLORS.accent, fontWeight: '500' },
    chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: SPACING.xs },
    chip: {
      borderWidth: 1,
      borderColor: COLORS.border,
      paddingVertical: 6,
      paddingHorizontal: 14,
      backgroundColor: COLORS.bg,
    },
    chipActive: { borderColor: COLORS.accent, backgroundColor: COLORS.accent },
    chipNews: { borderColor: COLORS.tagNewsBorder, backgroundColor: COLORS.tagNewsBg },
    chipAi: { borderColor: COLORS.warning, backgroundColor: COLORS.tagAiBg },
    chipEdited: { borderColor: COLORS.danger, backgroundColor: COLORS.tagEditedBg },
    chipNovel: { borderColor: COLORS.tagNovelBorder, backgroundColor: COLORS.tagNovelBg },
    chipText: { fontSize: 13, color: COLORS.textSecondary },
    chipTextActive: { color: '#fff', fontWeight: '600' },
    chipTextNews: { color: COLORS.tagNewsText, fontWeight: '600' },
    chipTextAi: { color: COLORS.tagAiText, fontWeight: '600' },
    chipTextEdited: { color: COLORS.tagEditedText, fontWeight: '600' },
    chipTextNovel: { color: COLORS.tagNovelText, fontWeight: '600' },
    footnoteRow: { flexDirection: 'row', alignItems: 'flex-start', gap: SPACING.xs, marginTop: SPACING.xs },
    footnoteIndex: {
      fontSize: 14,
      fontWeight: '600',
      color: COLORS.accent,
      paddingTop: SPACING.sm + 2,
      minWidth: 34,
    },
    footnoteDel: {
      borderWidth: 1,
      borderColor: COLORS.border,
      paddingHorizontal: 10,
      paddingVertical: SPACING.sm + 2,
      backgroundColor: COLORS.bgMuted,
    },
    footnoteDelText: { fontSize: 13, color: COLORS.danger },
    addBtn: {
      borderWidth: 1,
      borderStyle: 'dashed',
      borderColor: COLORS.accent,
      padding: SPACING.sm + 2,
      alignItems: 'center',
      marginTop: SPACING.xs,
    },
    addBtnText: { fontSize: 13, color: COLORS.accent, fontWeight: '500' },
    switchRow: { flexDirection: 'row', alignItems: 'center', marginTop: SPACING.md },
    btnDisabled: { opacity: 0.45 },
  });
