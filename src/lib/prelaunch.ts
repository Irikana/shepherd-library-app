// 预上线（预览上线）文章全生命周期服务：
// - 静默预上传：只写入 library/prelaunch/{slug}.html 与 library/prelaunch/index.html，
//   不动新闻板块、主页横幅、navigator.html、主要文章分类列表与站内搜索
// - 继续撰写：从 library/prelaunch/ 拉回并还原为可编辑草稿/表单，直接进入块编辑器续写
// - 确认正式上线：无损迁入目标分类目录、清理预上线区，并同步全部公开列表/搜索/新闻/横幅
// - 回退空间：
//   1) 预上线 → 退回本地草稿箱并从预上线区撤除
//   2) 已正式上线 → 一键撤回至预上线区（自动从新闻/主列表/横幅/搜索下架并迁回 library/prelaunch/）
import { deleteFile, getFile, listDir, putFile } from './github-client';
import {
  buildSearchKeywords,
  insertIntoLibraryHtml,
  insertIntoNavigatorHtml,
  insertSearchEntry,
  removeFromLibraryHtml,
  removeFromNavigatorHtml,
  removeSearchEntry,
  type ArticleCategory,
} from './article-sync';
import { extractBodyHtml, parseArticleMetadata, updateArticleHtml } from './article-parser';
import { htmlToMarkdown } from './html-to-markdown';
import { removeLatestArticleBanner, removeNewsItem, syncLatestArticleBanner, syncNewsSections } from './news-sync';
import { generateArticleHtml } from '../templates/article';
import { nowFormatted } from './date-format';
import { buildArticleFileSlug, generateArticleId, sanitizeArticleId } from './article-id';
import { useDraftsStore } from '../store/drafts-store';
import { prelaunchDraftId } from '../store/compose-store';
import { usePrelaunchStore, type PrelaunchRemoteItem } from '../store/prelaunch-store';
import type { TagColorMap } from './tag-colors';
import type { ArticleFormData, NewsKind } from '../types';

export const PRELAUNCH_DIR = 'library/prelaunch';
export const PRELAUNCH_INDEX_PATH = 'library/prelaunch/index.html';

function escapeHtml(s: string): string {
  return (s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 从 library/prelaunch/index.html 中解析当前展示的文章列表 */
export function parsePrelaunchIndexEntries(indexHtml: string): Array<{ fileName: string; title: string }> {
  const ulMatch = indexHtml.match(/<ul\b[^>]*class="article-list"[^>]*>([\s\S]*?)<\/ul>/i);
  if (!ulMatch) return [];
  const res: Array<{ fileName: string; title: string }> = [];
  const liRe = /<li(?:\s[^>]*)?>\s*<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>\s*<\/li>/gi;
  let m: RegExpExecArray | null;
  while ((m = liRe.exec(ulMatch[1])) !== null) {
    const href = m[1].trim();
    const fileName = href.split('/').pop() || href;
    const title = m[2].replace(/<[^>]+>/g, '').trim();
    if (fileName && fileName !== 'index.html') {
      res.push({ fileName, title: title || fileName });
    }
  }
  return res;
}

/** 向 library/prelaunch/index.html 的 <ul class="article-list"> 插入文章条目（已存在则更新标题） */
export function insertIntoPrelaunchIndex(
  indexHtml: string,
  fileName: string,
  displayTitle: string,
): string {
  const cleanFile = fileName.split('/').pop() || fileName;
  const safeTitle = escapeHtml(displayTitle || cleanFile);
  const existingRe = new RegExp(
    `(<li(?:\\s[^>]*)?>\\s*<a\\b[^>]*href="(?:\\.\\/)?${escapeRegex(cleanFile)}"[^>]*>)[\\s\\S]*?(<\\/a>\\s*<\\/li>)`,
    'i',
  );
  if (existingRe.test(indexHtml)) {
    return indexHtml.replace(existingRe, `$1${safeTitle}$2`);
  }
  const ulStart = indexHtml.search(/<ul\b[^>]*class="article-list"[^>]*>/i);
  if (ulStart < 0) return indexHtml;
  const ulEnd = indexHtml.indexOf('</ul>', ulStart);
  if (ulEnd < 0) return indexHtml;
  const li = `\n          <li><a href="${escapeHtml(cleanFile)}">${safeTitle}</a></li>`;
  return indexHtml.slice(0, ulEnd) + li + indexHtml.slice(ulEnd);
}

/** 从 library/prelaunch/index.html 中移除指定文件名的条目 */
export function removeFromPrelaunchIndex(indexHtml: string, fileName: string): string {
  const cleanFile = fileName.split('/').pop() || fileName;
  const pattern = new RegExp(
    `\\n?[ \\t]*<li(?=\\s|>)[^>]*>\\s*<a\\b[^>]*href="(?:\\.\\/)?${escapeRegex(cleanFile)}"[\\s\\S]*?<\\/li>`,
    'gi',
  );
  return indexHtml.replace(pattern, '');
}

/** 当文章在不同深度的目录间迁移时（如 library/prelaunch depth=1 <-> library/misc/experimental depth=2），重写站点相对路径前缀 */
export function rewriteArticleDepthPrefixes(
  html: string,
  fromCategoryDir: string,
  toCategoryDir: string,
): string {
  const fromDepth = Math.max(1, (fromCategoryDir || 'paper').split('/').filter(Boolean).length);
  const toDepth = Math.max(1, (toCategoryDir || 'paper').split('/').filter(Boolean).length);
  if (fromDepth === toDepth) return html;

  const oldRoot = '../'.repeat(fromDepth + 1);
  const newRoot = '../'.repeat(toDepth + 1);
  const oldLib = '../'.repeat(fromDepth);
  const newLib = '../'.repeat(toDepth);

  const rootEsc = escapeRegex(oldRoot);
  const libEsc = escapeRegex(oldLib);
  let out = html;

  // 1) 站点根资源/链接（css/, js/, image/, index.html, navigator.html）
  out = out.replace(
    new RegExp(`(href="|src="|openNavigator\\(\\s*['"]|window\\.open\\(\\s*['"])${rootEsc}`, 'g'),
    `$1${newRoot}`,
  );
  // 2) 图书馆同级页面（intro.html, rule.html, feature.html, library.html）
  out = out.replace(
    new RegExp(`(href=")${libEsc}(intro\\.html|rule\\.html|feature\\.html|library\\.html)`, 'g'),
    `$1${newLib}$2`,
  );
  return out;
}

/** 拉取 GitHub 上 library/prelaunch/ 目录与 index.html 列表，汇总所有当前预上线文章 */
export async function fetchPrelaunchItems(): Promise<PrelaunchRemoteItem[]> {
  let indexHtml = '';
  try {
    const idxRes = await getFile(PRELAUNCH_INDEX_PATH);
    indexHtml = idxRes.content;
  } catch {
    indexHtml = '';
  }
  const indexEntries = parsePrelaunchIndexEntries(indexHtml);
  const titleByFile = new Map(indexEntries.map((e) => [e.fileName, e.title]));

  let dirItems: Array<{ name: string; path: string; sha: string; type: string }> = [];
  try {
    dirItems = await listDir(PRELAUNCH_DIR);
  } catch {
    dirItems = [];
  }

  const articles = dirItems
    .filter((it) => it.type === 'file' && /\.html?$/i.test(it.name) && it.name.toLowerCase() !== 'index.html')
    .map((it) => ({
      fileName: it.name,
      fileSlug: it.name.replace(/\.html?$/i, ''),
      path: it.path,
      sha: it.sha,
      title: titleByFile.get(it.name) || it.name.replace(/\.html?$/i, ''),
    }));

  usePrelaunchStore.getState().setRemoteItems(articles);
  return articles;
}

/** 静默预上传一篇文章到 library/prelaunch/{slug}.html 并同步预上传索引子页 */
export async function uploadArticleToPrelaunch(opts: {
  form: ArticleFormData;
  tagColors: TagColorMap;
  existingSourcePath?: string | null;
}): Promise<{ filePath: string; fileSlug: string; steps: string[] }> {
  const { form, tagColors, existingSourcePath } = opts;
  const title = form.title.trim();
  const titleEn = form.titleEn.trim();
  const effectiveArticleId =
    sanitizeArticleId(form.articleId || '') ||
    generateArticleId({ date: form.createDate, title, titleEn, bodyMarkdown: form.bodyMarkdown });
  const fileSlug = buildArticleFileSlug(titleEn, effectiveArticleId);
  const fileName = `${fileSlug}.html`;
  const filePath = `${PRELAUNCH_DIR}/${fileName}`;
  const nowTime = nowFormatted();
  const steps: string[] = [];

  const finalForm: ArticleFormData = {
    ...form,
    articleId: effectiveArticleId,
    prelaunch: true,
    hidden: false,
    publishDate: form.publishDate || nowTime,
    lastModified: nowTime,
  };
  const html = generateArticleHtml(finalForm, 'prelaunch', tagColors);

  let existingSha: string | undefined;
  try {
    const existing = await getFile(filePath);
    existingSha = existing.sha;
  } catch {
    existingSha = undefined;
  }

  await putFile(filePath, html, {
    sha: existingSha,
    message: existingSha ? `更新预上线文章：${title}（移动端 App）` : `静默预上传：${title}（移动端 App）`,
  });
  steps.push(`已静默上传至预上线区：${filePath}`);

  // 若重命名了英文文件名，移除旧的预上线文件
  if (existingSourcePath && existingSourcePath !== filePath && existingSourcePath.startsWith(`${PRELAUNCH_DIR}/`)) {
    try {
      const oldFile = await getFile(existingSourcePath);
      await deleteFile(existingSourcePath, {
        sha: oldFile.sha,
        message: `清理重命名后的旧预上线文件：${existingSourcePath}`,
      });
      steps.push(`已清理旧预上线文件：${existingSourcePath}`);
    } catch {
      // 忽略已不存在的旧文件
    }
  }

  // 仅同步 library/prelaunch/index.html（不动 library.html / navigator / 新闻 / 横幅 / 搜索）
  try {
    const idxFile = await getFile(PRELAUNCH_INDEX_PATH);
    let updatedIdx = idxFile.content;
    if (existingSourcePath && existingSourcePath !== filePath) {
      updatedIdx = removeFromPrelaunchIndex(updatedIdx, existingSourcePath.split('/').pop() || '');
    }
    updatedIdx = insertIntoPrelaunchIndex(updatedIdx, fileName, title);
    if (updatedIdx !== idxFile.content) {
      await putFile(PRELAUNCH_INDEX_PATH, updatedIdx, {
        sha: idxFile.sha,
        message: `预上线子页同步：${title}（移动端 App）`,
      });
      steps.push('library/prelaunch/index.html 已同步展示');
    } else {
      steps.push('library/prelaunch/index.html 无需改动');
    }
  } catch (err) {
    steps.push(`[失败] 预上线子页更新失败：${(err as Error).message}`);
  }

  await usePrelaunchStore.getState().upsertRecord({
    id: fileSlug,
    fileSlug,
    title,
    titleEn: fileSlug,
    categoryKey: form.category || 'normal',
    isNews: Boolean(form.isNews),
    status: 'prelaunch',
    prelaunchPath: filePath,
  });

  await fetchPrelaunchItems();
  return { filePath, fileSlug, steps };
}

/** 从预上线区加载文章供「继续撰写」使用 */
export async function loadPrelaunchForCompose(prelaunchPath: string): Promise<{
  form: ArticleFormData | null;
  markdownOk: boolean;
  html: string;
}> {
  const { content } = await getFile(prelaunchPath);
  const meta = parseArticleMetadata(content, prelaunchPath);
  if (!meta) return { form: null, markdownOk: false, html: content };
  const bodyHtml = extractBodyHtml(content, true);
  const md = bodyHtml !== null ? htmlToMarkdown(bodyHtml) : null;
  if (md === null) {
    return { form: { ...meta, prelaunch: true }, markdownOk: false, html: content };
  }
  return {
    form: {
      ...meta,
      bodyMarkdown: md,
      prelaunch: true,
    },
    markdownOk: true,
    html: content,
  };
}

/** 确认正式上线：把 prelaunchPath 的文章迁至目标分类目录并全站同步（含回退记录） */
export async function promotePrelaunchToPublish(opts: {
  prelaunchPath: string;
  targetCategory: ArticleCategory;
  tagColors: TagColorMap;
  publishAsNews?: boolean;
  newsKind?: NewsKind;
  posterBase64?: string | null;
}): Promise<{ publishedPath: string; steps: string[] }> {
  const {
    prelaunchPath,
    targetCategory,
    tagColors,
    publishAsNews,
    newsKind = 'text',
    posterBase64 = null,
  } = opts;
  const steps: string[] = [];

  const src = await getFile(prelaunchPath);
  const parsedMeta = parseArticleMetadata(src.content, prelaunchPath);
  const fileName = prelaunchPath.split('/').pop() || 'article.html';
  const fileSlug = fileName.replace(/\.html?$/i, '');
  const title = parsedMeta?.title || fileSlug;
  const titleEn = parsedMeta?.titleEn || fileSlug;
  const isNews = publishAsNews ?? parsedMeta?.isNews ?? false;
  const uploadTime = nowFormatted();

  const syncedTags = (() => {
    const base = [...(parsedMeta?.tags ?? [])].filter((t) => t !== '无');
    const hasNews = base.includes('新闻');
    if (isNews && !hasNews) return [...base, '新闻'];
    if (!isNews && hasNews) return base.filter((t) => t !== '新闻');
    return base;
  })();

  const finalForm: ArticleFormData = parsedMeta
    ? {
        ...parsedMeta,
        tags: syncedTags,
        category: targetCategory.key,
        isNews,
        hidden: false,
        prelaunch: false,
        publishDate: uploadTime,
        lastModified: uploadTime,
      }
    : {
        entryType: 'article',
        title,
        titleEn,
        author: '薛柯道',
        createDate: uploadTime,
        publishDate: uploadTime,
        lastModified: uploadTime,
        articleType: '信息文章',
        tags: syncedTags,
        recordingDuration: '',
        bodyMarkdown: '',
        footerNote: '',
        footnotes: [],
        includeMathJax: src.content.includes('MathJax-script'),
        category: targetCategory.key,
        aliases: '',
        knowledgeCategory: 'phenomenon',
        relatedEntries: '',
        isNews,
        hidden: false,
        prelaunch: false,
      };

  // 先按无损 HTML 重定位并更新元数据（保留所有正文排版、公式与附件引用）
  let targetHtml = rewriteArticleDepthPrefixes(src.content, 'prelaunch', targetCategory.dir);
  targetHtml = updateArticleHtml(targetHtml, finalForm, tagColors);

  const publishedPath = `library/${targetCategory.dir}/${fileName}`;
  const posterPath = isNews && newsKind === 'poster' && posterBase64 ? `image/poster/${fileSlug}.png` : null;

  if (posterPath && posterBase64) {
    let existingPosterSha: string | undefined;
    try {
      const exPoster = await getFile(posterPath);
      existingPosterSha = exPoster.sha;
    } catch {
      existingPosterSha = undefined;
    }
    await putFile(posterPath, posterBase64, {
      sha: existingPosterSha,
      message: `新闻海报：${title}（移动端 App）`,
      contentIsBase64: true,
    });
    steps.push(`海报已上传：${posterPath}`);
  }

  let existingTargetSha: string | undefined;
  try {
    const ex = await getFile(publishedPath);
    existingTargetSha = ex.sha;
  } catch {
    existingTargetSha = undefined;
  }

  await putFile(publishedPath, targetHtml, {
    sha: existingTargetSha,
    message: `确认正式上线：${title}（移动端 App）`,
  });
  steps.push(`文章已正式上线至：${publishedPath}`);

  // 从 prelaunch 目录与预上线子页撤下
  try {
    await deleteFile(prelaunchPath, {
      sha: src.sha,
      message: `迁出预上线区：${title}（已正式上线）`,
    });
    steps.push(`已从预上线目录移出：${prelaunchPath}`);
  } catch (err) {
    steps.push(`[失败] 删除旧预上线文件失败：${(err as Error).message}`);
  }

  try {
    const idxFile = await getFile(PRELAUNCH_INDEX_PATH);
    const updatedIdx = removeFromPrelaunchIndex(idxFile.content, fileName);
    if (updatedIdx !== idxFile.content) {
      await putFile(PRELAUNCH_INDEX_PATH, updatedIdx, {
        sha: idxFile.sha,
        message: `正式上线移出预上线列表：${title}（移动端 App）`,
      });
      steps.push('预上线子页已移除该条目');
    }
  } catch (err) {
    steps.push(`[失败] 预上线子页移除条目失败：${(err as Error).message}`);
  }

  // 同步全站搜索 / library.html / navigator / 最新文章横幅 / 新闻
  try {
    const { content, sha } = await getFile('js/library-dynamic.js');
    const updated = insertSearchEntry(content, {
      title,
      keywords: buildSearchKeywords(finalForm),
      urlPath: publishedPath,
    });
    if (updated !== content) {
      await putFile('js/library-dynamic.js', updated, {
        sha,
        message: `站内搜索同步：${title}（移动端 App）`,
      });
      steps.push('站内搜索数据已同步');
    }
  } catch {
    steps.push('[失败] 站内搜索同步失败');
  }

  try {
    const { content, sha } = await getFile('library/library.html');
    const updated = insertIntoLibraryHtml(content, targetCategory, fileName, title);
    if (updated !== content) {
      await putFile('library/library.html', updated, {
        sha,
        message: `文章列表同步：${title}（移动端 App）`,
      });
      steps.push('library/library.html 已同步');
    }
  } catch {
    steps.push('[失败] library.html 同步失败');
  }

  try {
    const { content, sha } = await getFile('en/library/library.html');
    const updated = insertIntoLibraryHtml(content, targetCategory, fileName, titleEn, true);
    if (updated !== content) {
      await putFile('en/library/library.html', updated, {
        sha,
        message: `Article list sync: ${fileSlug} (mobile app)`,
      });
      steps.push('en/library/library.html 已同步');
    }
  } catch {
    steps.push('[失败] en/library/library.html 同步失败');
  }

  try {
    const { content, sha } = await getFile('navigator.html');
    const updated = insertIntoNavigatorHtml(content, targetCategory, fileName, title);
    if (updated !== content) {
      await putFile('navigator.html', updated, {
        sha,
        message: `导航枢纽同步：${title}（移动端 App）`,
      });
      steps.push('navigator.html 已同步');
    }
  } catch {
    steps.push('[失败] navigator.html 同步失败');
  }

  const bannerSteps = await syncLatestArticleBanner({
    title,
    titleEn,
    publishDate: uploadTime,
    relHref: publishedPath,
  });
  steps.push(...bannerSteps);

  if (isNews) {
    const newsSteps = await syncNewsSections({
      title,
      titleEn: fileSlug,
      date: finalForm.createDate,
      publishDate: uploadTime,
      kind: newsKind,
      posterPath: posterPath ?? undefined,
      categoryDir: targetCategory.dir,
    });
    steps.push(...newsSteps);
  }

  await usePrelaunchStore.getState().upsertRecord({
    id: fileSlug,
    fileSlug,
    title,
    titleEn: fileSlug,
    categoryKey: targetCategory.key,
    isNews,
    status: 'published',
    prelaunchPath,
    publishedPath,
  });

  // 正式上线后同步清理可能残留的同源预上线本地修改草稿
  await useDraftsStore.getState().remove(prelaunchDraftId(prelaunchPath));

  await fetchPrelaunchItems();
  return { publishedPath, steps };
}

/** 回退 1：将预上线文章保存为本地草稿后，从仓库预上线区撤除（保留全文不丢失） */
export async function rollbackPrelaunchToDraft(prelaunchPath: string): Promise<string[]> {
  const steps: string[] = [];
  const src = await getFile(prelaunchPath);
  const fileName = prelaunchPath.split('/').pop() || 'draft.html';
  const fileSlug = fileName.replace(/\.html?$/i, '');
  const meta = parseArticleMetadata(src.content, prelaunchPath);
  const bodyHtml = extractBodyHtml(src.content, true);
  const md = bodyHtml !== null ? htmlToMarkdown(bodyHtml) : null;

  if (meta) {
    await useDraftsStore.getState().remove(prelaunchDraftId(prelaunchPath));
    const draftForm: ArticleFormData = {
      ...meta,
      bodyMarkdown: md ?? bodyHtml ?? '',
      prelaunch: true,
    };
    await useDraftsStore.getState().upsert({
      id: `prelaunch-rollback-${fileSlug}-${Date.now()}`,
      title: meta.title || fileSlug,
      updatedAt: Date.now(),
      form: draftForm,
      kind: 'article',
    });
    steps.push(`已将完整正文备份退回至本地「草稿箱」：${meta.title || fileSlug}`);
  }

  await deleteFile(prelaunchPath, {
    sha: src.sha,
    message: `退回草稿并撤除预上线文章：${meta?.title || fileSlug}（移动端 App）`,
  });
  steps.push(`已从仓库预上线区撤除：${prelaunchPath}`);

  try {
    const idxFile = await getFile(PRELAUNCH_INDEX_PATH);
    const updatedIdx = removeFromPrelaunchIndex(idxFile.content, fileName);
    if (updatedIdx !== idxFile.content) {
      await putFile(PRELAUNCH_INDEX_PATH, updatedIdx, {
        sha: idxFile.sha,
        message: `撤除预上线列表条目：${meta?.title || fileSlug}（移动端 App）`,
      });
      steps.push('library/prelaunch/index.html 已同步移除条目');
    }
  } catch (err) {
    steps.push(`[失败] 预上线子页更新失败：${(err as Error).message}`);
  }

  await usePrelaunchStore.getState().removeRecord(fileSlug);
  await fetchPrelaunchItems();
  return steps;
}

/** 回退 2：把已正式上线的文章撤回至「预上线状态」（从新闻/主列表/横幅/搜索下架，迁回 library/prelaunch/） */
export async function rollbackPublishedToPrelaunch(opts: {
  publishedPath: string;
  targetCategory: ArticleCategory;
  tagColors: TagColorMap;
  wasNews?: boolean;
}): Promise<{ prelaunchPath: string; steps: string[] }> {
  const { publishedPath, targetCategory, tagColors, wasNews } = opts;
  const steps: string[] = [];

  const src = await getFile(publishedPath);
  const parsedMeta = parseArticleMetadata(src.content, publishedPath);
  const fileName = publishedPath.split('/').pop() || 'article.html';
  const fileSlug = fileName.replace(/\.html?$/i, '');
  const title = parsedMeta?.title || fileSlug;
  const isNews = wasNews ?? parsedMeta?.isNews ?? false;
  const prelaunchPath = `${PRELAUNCH_DIR}/${fileName}`;

  const nextForm: ArticleFormData = parsedMeta
    ? {
        ...parsedMeta,
        category: targetCategory.key,
        isNews,
        hidden: false,
        prelaunch: true,
        lastModified: nowFormatted(),
      }
    : {
        entryType: 'article',
        title,
        titleEn: fileSlug,
        author: '薛柯道',
        createDate: nowFormatted(),
        publishDate: nowFormatted(),
        lastModified: nowFormatted(),
        articleType: '信息文章',
        tags: [],
        recordingDuration: '',
        bodyMarkdown: '',
        footerNote: '',
        footnotes: [],
        includeMathJax: src.content.includes('MathJax-script'),
        category: targetCategory.key,
        aliases: '',
        knowledgeCategory: 'phenomenon',
        relatedEntries: '',
        isNews,
        hidden: false,
        prelaunch: true,
      };

  let prelaunchHtml = rewriteArticleDepthPrefixes(src.content, targetCategory.dir, 'prelaunch');
  prelaunchHtml = updateArticleHtml(prelaunchHtml, nextForm, tagColors);

  let existingPreSha: string | undefined;
  try {
    const ex = await getFile(prelaunchPath);
    existingPreSha = ex.sha;
  } catch {
    existingPreSha = undefined;
  }

  await putFile(prelaunchPath, prelaunchHtml, {
    sha: existingPreSha,
    message: `撤回正式上线至预上线区：${title}（移动端 App）`,
  });
  steps.push(`已迁回预上线区：${prelaunchPath}`);

  // 加入 prelaunch/index.html
  try {
    const idxFile = await getFile(PRELAUNCH_INDEX_PATH);
    const updatedIdx = insertIntoPrelaunchIndex(idxFile.content, fileName, title);
    if (updatedIdx !== idxFile.content) {
      await putFile(PRELAUNCH_INDEX_PATH, updatedIdx, {
        sha: idxFile.sha,
        message: `撤回加入预上线子页：${title}（移动端 App）`,
      });
      steps.push('library/prelaunch/index.html 已添加条目');
    }
  } catch (err) {
    steps.push(`[失败] 预上线子页同步失败：${(err as Error).message}`);
  }

  // 从公开列表、导航、搜索、新闻、最新横幅全面撤下
  try {
    const { content, sha } = await getFile('library/library.html');
    const updated = removeFromLibraryHtml(content, targetCategory, fileName);
    if (updated !== content) {
      await putFile('library/library.html', updated, { sha, message: `撤回至预上线（列表移除）：${title}` });
      steps.push('library/library.html 已移除');
    }
  } catch {
    steps.push('[失败] library.html 移除失败');
  }

  try {
    const { content, sha } = await getFile('en/library/library.html');
    const updated = removeFromLibraryHtml(content, targetCategory, fileName);
    if (updated !== content) {
      await putFile('en/library/library.html', updated, { sha, message: `Rollback to prelaunch: ${fileSlug}` });
      steps.push('en/library/library.html 已移除');
    }
  } catch {
    steps.push('[失败] en/library/library.html 移除失败');
  }

  try {
    const { content, sha } = await getFile('navigator.html');
    const updated = removeFromNavigatorHtml(content, targetCategory, fileName);
    if (updated !== content) {
      await putFile('navigator.html', updated, { sha, message: `撤回至预上线（导航移除）：${title}` });
      steps.push('navigator.html 已移除');
    }
  } catch {
    steps.push('[失败] navigator.html 移除失败');
  }

  try {
    const { content, sha } = await getFile('js/library-dynamic.js');
    const updated = removeSearchEntry(content, publishedPath);
    if (updated !== content) {
      await putFile('js/library-dynamic.js', updated, { sha, message: `撤回至预上线（搜索移除）：${title}` });
      steps.push('站内搜索已撤下');
    }
  } catch {
    steps.push('[失败] 站内搜索移除失败');
  }

  if (isNews) {
    const newsSteps = await removeNewsItem({
      title,
      titleEn: fileSlug,
      date: nextForm.createDate,
      kind: 'text',
      categoryDir: targetCategory.dir,
    });
    steps.push(...newsSteps);
  }

  const bannerRem = await removeLatestArticleBanner(publishedPath);
  steps.push(...bannerRem);

  // 最后删除原公开目录文件
  try {
    await deleteFile(publishedPath, {
      sha: src.sha,
      message: `撤回至预上线区移除正式路径：${publishedPath}`,
    });
    steps.push(`已移除原公开文件：${publishedPath}`);
  } catch (err) {
    steps.push(`[失败] 移除原公开文件失败：${(err as Error).message}`);
  }

  await usePrelaunchStore.getState().upsertRecord({
    id: fileSlug,
    fileSlug,
    title,
    titleEn: fileSlug,
    categoryKey: targetCategory.key,
    isNews,
    status: 'prelaunch',
    prelaunchPath,
  });

  await fetchPrelaunchItems();
  return { prelaunchPath, steps };
}
