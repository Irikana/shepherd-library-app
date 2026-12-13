// 文章标识符生成与文件名拼接工具（方案 1：{slug}-{id}.html，选项 A：日期前缀 + FNV-1a Base36 短哈希）
// 输出严格仅含小写英文字母与数字 [0-9a-z]，用于在保留中文/英文重名自由的同时确保仓库文件路径唯一。
import { toCamelCaseFileSlug } from './path-codec';

/** 将字符串按 UTF-8 编码展开为字节数组（不依赖环境 TextEncoder，React Native Hermes 与 Node 行为一致） */
function toUtf8Bytes(input: string): number[] {
  const encoded = encodeURIComponent(input);
  const bytes: number[] = [];
  for (let i = 0; i < encoded.length; i++) {
    if (encoded[i] === '%') {
      bytes.push(parseInt(encoded.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      bytes.push(encoded.charCodeAt(i));
    }
  }
  return bytes;
}

/** 32 位 FNV-1a 哈希，返回无符号 32 位整数 */
function fnv1a32(bytes: number[]): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    hash ^= bytes[i];
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** 提取日期为 6 位 yymmdd（支持 YYYY/MM/DD/HH/mm、YYYY-MM-DD、YYYYMMDD） */
export function extractShortDatePrefix(dateStr?: string): string {
  const m = (dateStr || '').match(/(\d{4})\D+(\d{1,2})\D+(\d{1,2})/);
  if (m) {
    const yy = m[1].slice(-2);
    const mm = String(parseInt(m[2], 10)).padStart(2, '0');
    const dd = String(parseInt(m[3], 10)).padStart(2, '0');
    return `${yy}${mm}${dd}`;
  }
  const now = new Date();
  const yy = String(now.getFullYear()).slice(-2);
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  return `${yy}${mm}${dd}`;
}

/** 提取正文首个有效文字/字母字符（优先跳过 Markdown 标题行、列表前缀、代码块标记与 HTML 标签） */
export function extractBodyFirstChar(markdown?: string): string {
  const norm = (markdown || '').replace(/\r\n/g, '\n').replace(/<[^>]+>/g, ' ');
  const withoutHeadings = norm.replace(/^[ \t]*#{1,6}[ \t]+[^\n]*$/gm, '');
  const source = withoutHeadings.trim() ? withoutHeadings : norm;
  const cleaned = source
    .replace(/^[ \t]*(?:#{1,6}|>+|\*+|-+|\+|\d+\.|```+[a-zA-Z0-9_-]*|~~~+)[ \t]*/gm, '')
    .replace(/[\s*_~`\[\]()!$\\|]+/g, '');
  if (!cleaned) return '';
  const chars = Array.from(cleaned);
  return chars[0] || '';
}

/**
 * 规范化用户/文件里的文章标识符：仅保留 [0-9a-z]，长度上限 24。
 */
export function sanitizeArticleId(raw: string): string {
  return (raw || '').toLowerCase().replace(/[^0-9a-z]/g, '').slice(0, 24);
}

/**
 * 生成 12 位小写字母数字文章标识符（选项 A）：
 * - 前 6 位：年月日 yymmdd（按文件名自然时间排序）
 * - 后 6 位：以「完整日期 + 中文标题 + 英文标题 + 正文首字（Unicode/UTF-8 码点）+ 可选 salt」为输入的 FNV-1a Base36 短指纹
 */
export function generateArticleId(opts: {
  date?: string;
  title?: string;
  titleEn?: string;
  bodyMarkdown?: string;
  salt?: string;
}): string {
  const yymmdd = extractShortDatePrefix(opts.date);
  const firstChar = extractBodyFirstChar(opts.bodyMarkdown);
  const firstCp = firstChar ? String(firstChar.codePointAt(0) ?? 0) : '0';
  const payload = [
    (opts.date || yymmdd).trim(),
    (opts.title || '').trim(),
    (opts.titleEn || '').trim(),
    firstCp,
    (opts.salt || '').trim(),
  ].join('\0');
  const h = fnv1a32(toUtf8Bytes(payload));
  const suffix = h.toString(36).padStart(6, '0').slice(-6);
  return `${yymmdd}${suffix}`;
}

/**
 * 方案 1 文件名生成（不含 .html 后缀）：
 * - 有有效 articleId 时输出 `{slug}-{articleId}`（防止重复拼接）
 * - 无 articleId 时退回纯 `{slug}`（兼容历史文章与未启用标识符的编辑流）
 */
export function buildArticleFileSlug(titleEn: string, articleId?: string): string {
  const cleanId = sanitizeArticleId(articleId || '');
  const trimmed = (titleEn || '').trim().replace(/\.html?$/i, '');
  const strippedRaw = cleanId ? stripArticleIdFromSlug(trimmed, cleanId) : trimmed;
  const baseSlug = toCamelCaseFileSlug(strippedRaw) || strippedRaw;
  if (!baseSlug) return cleanId;
  if (!cleanId) return baseSlug;
  if (baseSlug.toLowerCase().endsWith(`-${cleanId}`)) return baseSlug;
  return `${baseSlug}-${cleanId}`;
}

/**
 * 解析已有文件名时剥离末尾的 `-{articleId}` 后缀，还原表单中的干净英文标题。
 */
export function stripArticleIdFromSlug(fileSlug: string, articleId?: string): string {
  const cleanId = sanitizeArticleId(articleId || '');
  if (!cleanId) return fileSlug;
  const suffix = `-${cleanId}`;
  if (fileSlug.toLowerCase().endsWith(suffix)) {
    return fileSlug.slice(0, fileSlug.length - suffix.length);
  }
  return fileSlug;
}
